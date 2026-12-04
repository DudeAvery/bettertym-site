-- Phone numbers match however they're written: "+1 (330) 555-0142", "330.555.0142" and
-- "3305550142" are the same number for imports and for delete on request.
create or replace function private.phone_key(p text) returns text
language sql immutable set search_path = '' as $$
  select case when length(d) = 11 and left(d, 1) = '1' then substr(d, 2) else nullif(d, '') end
  from (select regexp_replace(coalesce(p, ''), '\D', '', 'g') as d) x;
$$;
revoke all on function private.phone_key(text) from public, anon;
grant execute on function private.phone_key(text) to authenticated, service_role;
create index contacts_site_phone_key on public.contacts(site_id, private.phone_key(phone)) where phone is not null;
create index leads_site_phone_key on public.leads(site_id, private.phone_key(phone)) where phone is not null;
create index leads_site_email on public.leads(site_id, lower(email)) where email is not null;

create or replace function public.crm_import(p_site uuid, p_import uuid, p_rows jsonb, p_mode text default 'fill', p_file text default null)
returns table (import_id uuid, added int, updated int, skipped int)
language plpgsql security definer set search_path = '' as $$
declare
  v_import uuid := p_import;
  r jsonb;
  v_name text; v_email text; v_phone text; v_digits text; v_status text; v_tags text[]; v_follow date; v_added timestamptz;
  v_id uuid;
  c public.contacts;
  n_added int := 0; n_updated int := 0; n_skipped int := 0;
  v_note text;
  v_changed boolean;
begin
  if not private.is_owner(p_site) then raise exception 'Only an owner can import.' using errcode = '42501'; end if;
  if jsonb_typeof(p_rows) <> 'array' or jsonb_array_length(p_rows) > 1000 then
    raise exception 'Send up to 1,000 people at a time.' using errcode = '22023';
  end if;
  if coalesce(p_mode, 'fill') not in ('fill', 'skip') then raise exception 'Unknown import mode.' using errcode = '22023'; end if;
  if v_import is null then
    insert into public.imports (site_id, user_email, file_name)
    values (p_site, (select u.email from auth.users u where u.id = auth.uid()), left(p_file, 200))
    returning id into v_import;
  elsif not exists (select 1 from public.imports i where i.id = v_import and i.site_id = p_site and i.undone_at is null) then
    raise exception 'That import has ended. Start again.' using errcode = '22023';
  end if;
  if (select count(*) from private.import_changes ch where ch.import_id = v_import) + jsonb_array_length(p_rows) > 20000 then
    raise exception 'One import can bring in up to 20,000 people.' using errcode = '54000';
  end if;

  for r in select * from jsonb_array_elements(p_rows) loop
    v_name := nullif(left(trim(coalesce(r->>'name', '')), 200), '');
    v_email := lower(nullif(trim(coalesce(r->>'email', '')), ''));
    if v_email is not null and (v_email !~ '^[^\s@]+@[^\s@]+\.[^\s@]+$' or char_length(v_email) > 320) then v_email := null; end if;
    v_phone := nullif(left(trim(coalesce(r->>'phone', '')), 50), '');
    v_digits := nullif(regexp_replace(coalesce(v_phone, ''), '\D', '', 'g'), '');
    v_status := case when r->>'status' in ('new', 'contacted', 'customer', 'not_a_fit') then r->>'status' end;
    select coalesce(array_agg(distinct left(trim(t), 30)) filter (where trim(t) <> ''), '{}')
      into v_tags from jsonb_array_elements_text(case when jsonb_typeof(r->'tags') = 'array' then r->'tags' else '[]' end) t;
    v_tags := v_tags[1:20];
    v_follow := case when coalesce(r->>'follow_up_on', '') ~ '^\d{4}-\d{2}-\d{2}$' then (r->>'follow_up_on')::date end;
    v_added := case when coalesce(r->>'added_on', '') ~ '^\d{4}-\d{2}-\d{2}' and (r->>'added_on')::date <= current_date then (r->>'added_on')::timestamptz end;

    if v_name is null and v_email is null and v_phone is null then
      n_skipped := n_skipped + 1;
      continue;
    end if;

    v_id := null;
    if v_email is not null then
      select x.id into v_id from public.contacts x where x.site_id = p_site and lower(x.email) = v_email limit 1;
    end if;
    if v_id is null and length(private.phone_key(v_phone)) >= 7 then
      select x.id into v_id from public.contacts x
      where x.site_id = p_site and private.phone_key(x.phone) = private.phone_key(v_phone) limit 1;
    end if;

    if v_id is null then
      insert into public.contacts (site_id, name, email, phone, status, tags, follow_up_on, created_at, updated_at)
      values (p_site, v_name, v_email, v_phone, coalesce(v_status, 'new'), v_tags, v_follow, coalesce(v_added, now()), now())
      returning id into v_id;
      insert into private.import_changes (import_id, contact_id, before) values (v_import, v_id, null) on conflict do nothing;
      n_added := n_added + 1;
    elsif p_mode = 'skip' and not exists (select 1 from private.import_changes ch where ch.import_id = v_import and ch.contact_id = v_id) then
      n_skipped := n_skipped + 1;
      continue;
    else
      select * into c from public.contacts x where x.id = v_id;
      -- Remember how they were before this import touched them (only the first time).
      insert into private.import_changes (import_id, contact_id, before)
      values (v_import, v_id, jsonb_build_object('name', c.name, 'email', c.email, 'phone', c.phone, 'status', c.status,
                                                  'tags', to_jsonb(c.tags), 'follow_up_on', c.follow_up_on))
      on conflict do nothing;
      v_changed := (c.name is null and v_name is not null) or (c.email is null and v_email is not null)
        or (c.phone is null and v_phone is not null) or (c.status = 'new' and coalesce(v_status, 'new') <> 'new')
        or not (v_tags <@ c.tags) or (c.follow_up_on is null and v_follow is not null);
      if v_changed then
        update public.contacts x set
          name = coalesce(x.name, v_name),
          email = coalesce(x.email, case when not exists (select 1 from public.contacts y where y.site_id = p_site and lower(y.email) = v_email) then v_email end),
          phone = coalesce(x.phone, v_phone),
          status = case when x.status = 'new' and v_status is not null then v_status else x.status end,
          tags = (select coalesce(array_agg(distinct t), '{}') from unnest(x.tags || v_tags) t)[1:20],
          follow_up_on = coalesce(x.follow_up_on, v_follow)
        where x.id = v_id;
      end if;
      n_updated := n_updated + 1;
    end if;

    for v_note in select left(trim(n), 5000) from jsonb_array_elements_text(case when jsonb_typeof(r->'notes') = 'array' then r->'notes' else '[]' end) n
                  where trim(n) <> '' limit 20 loop
      insert into public.contact_notes (site_id, contact_id, author_id, body, import_id)
      values (p_site, v_id, auth.uid(), v_note, v_import);
    end loop;
  end loop;

  update public.imports i set added = i.added + n_added, updated = i.updated + n_updated, skipped = i.skipped + n_skipped
  where i.id = v_import;
  return query select v_import, n_added, n_updated, n_skipped;
end;
$$;

create or replace function public.forget_person(p_site uuid, p_contact uuid default null, p_lead uuid default null, p_dry_run boolean default true)
returns table (messages int, notes int, profile boolean)
language plpgsql security definer set search_path = '' as $$
declare
  v_contact uuid := p_contact;
  v_emails text[] := '{}';
  v_phones text[] := '{}';
  v_email text;
  v_phone text;
  n_messages int;
  n_notes int := 0;
begin
  if not private.is_owner(p_site) then
    raise exception 'Only an owner can delete someone''s information.' using errcode = '42501';
  end if;
  if p_lead is not null then
    select l.contact_id, lower(nullif(trim(l.email), '')), private.phone_key(l.phone)
      into v_contact, v_email, v_phone
    from public.leads l where l.id = p_lead and l.site_id = p_site;
    if not found then raise exception 'That message isn''t here anymore.' using errcode = 'P0002'; end if;
    v_contact := coalesce(p_contact, v_contact);
    v_emails := array_remove(array[v_email], null);
    v_phones := array_remove(array[v_phone], null);
  end if;
  if v_contact is not null then
    select lower(nullif(trim(c.email), '')), private.phone_key(c.phone)
      into v_email, v_phone
    from public.contacts c where c.id = v_contact and c.site_id = p_site;
    if not found then raise exception 'That person isn''t here anymore.' using errcode = 'P0002'; end if;
    v_emails := array_remove(v_emails || v_email, null);
    v_phones := array_remove(v_phones || v_phone, null);
  elsif p_lead is null then
    raise exception 'Choose who to delete.' using errcode = '22023';
  end if;
  -- Short numbers (an extension, a typo) would match strangers.
  select coalesce(array_agg(x), '{}') into v_phones from unnest(v_phones) x where length(x) >= 7;

  select count(*) into n_messages from public.leads l
  where l.site_id = p_site
    and (l.id = p_lead
         or (v_contact is not null and l.contact_id = v_contact)
         or lower(l.email) = any(v_emails)
         or private.phone_key(l.phone) = any(v_phones));
  if v_contact is not null then
    select count(*) into n_notes from public.contact_notes n where n.contact_id = v_contact;
  end if;
  if p_dry_run then
    return query select n_messages, n_notes, v_contact is not null;
    return;
  end if;

  delete from public.leads l
  where l.site_id = p_site
    and (l.id = p_lead
         or (v_contact is not null and l.contact_id = v_contact)
         or lower(l.email) = any(v_emails)
         or private.phone_key(l.phone) = any(v_phones));
  if v_contact is not null then
    delete from public.contacts c where c.id = v_contact and c.site_id = p_site; -- their notes go with it
  end if;
  delete from private.thanks_sent t
  where t.site_id = p_site and t.email_hash = any(array(select encode(extensions.digest(e, 'sha256'), 'hex') from unnest(v_emails) e));
  perform private.log_activity(p_site, 'delete', format('Deleted a person''s information on request: %s, %s website message%s and %s note%s',
    case when v_contact is not null then 'their customer profile' else 'no profile' end,
    n_messages, case when n_messages = 1 then '' else 's' end, n_notes, case when n_notes = 1 then '' else 's' end));
  return query select n_messages, n_notes, v_contact is not null;
end;
$$;
