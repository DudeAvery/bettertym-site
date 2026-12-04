-- Importing customers from a spreadsheet or contacts file. The portal reads the file and
-- matches its columns; this saves the people in batches, matches anyone already here by
-- email or phone, and remembers enough to undo the whole import later.

create table public.imports (
  id uuid primary key default gen_random_uuid(),
  site_id uuid not null references public.sites(id) on delete cascade,
  user_id uuid references auth.users(id) on delete set null default auth.uid(),
  user_email text,
  file_name text check (char_length(file_name) <= 200),
  added int not null default 0,
  updated int not null default 0,
  skipped int not null default 0,
  created_at timestamptz not null default now(),
  undone_at timestamptz
);
create index imports_site_time on public.imports(site_id, created_at desc);
create index imports_user on public.imports(user_id);
alter table public.imports enable row level security;
revoke all on public.imports from anon;
revoke insert, update, delete on public.imports from authenticated;
create policy "owners see imports" on public.imports for select to authenticated using (private.is_owner(site_id));

-- What each import changed. before = null means the import added that person.
create table private.import_changes (
  import_id uuid not null references public.imports(id) on delete cascade,
  contact_id uuid not null,
  before jsonb,
  primary key (import_id, contact_id)
);
create index import_changes_contact on private.import_changes(contact_id);

alter table public.contact_notes add column import_id uuid references public.imports(id) on delete set null;
create index contact_notes_import on public.contact_notes(import_id);
revoke insert on public.contact_notes from authenticated;
grant insert (site_id, contact_id, author_id, body) on public.contact_notes to authenticated;

-- p_rows: [{name, email, phone, status, tags: [], follow_up_on, added_on, notes: []}], up to 1,000 a call.
-- p_mode: 'fill' adds to people already here (fills blanks, adds tags and notes); 'skip' leaves them alone.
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
    if v_id is null and v_digits is not null and length(v_digits) >= 7 then
      select x.id into v_id from public.contacts x
      where x.site_id = p_site and x.phone is not null and regexp_replace(x.phone, '\D', '', 'g') = v_digits limit 1;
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

-- Called once after the last batch, for the activity record.
create or replace function public.crm_import_done(p_import uuid) returns void
language plpgsql security definer set search_path = '' as $$
declare i public.imports;
begin
  select * into i from public.imports x where x.id = p_import;
  if not found or not private.is_owner(i.site_id) then raise exception 'That import isn''t here.' using errcode = 'P0002'; end if;
  perform private.log_activity(i.site_id, 'import', format('Imported %s: %s added, %s updated, %s skipped',
    coalesce(i.file_name, 'a list'), i.added, i.updated, i.skipped));
end;
$$;

-- Undo: removes people the import added (unless they've since sent a website message or
-- got a note from someone), puts back what it changed on people already here, and removes
-- its notes.
create or replace function public.crm_import_undo(p_import uuid)
returns table (removed int, restored int, kept int)
language plpgsql security definer set search_path = '' as $$
declare
  i public.imports;
  ch record;
  n_removed int := 0; n_restored int := 0; n_kept int := 0;
begin
  select * into i from public.imports x where x.id = p_import;
  if not found or not private.is_owner(i.site_id) then raise exception 'That import isn''t here.' using errcode = 'P0002'; end if;
  if i.undone_at is not null then raise exception 'That import was already undone.' using errcode = '22023'; end if;

  delete from public.contact_notes n where n.import_id = p_import;
  for ch in select * from private.import_changes x where x.import_id = p_import loop
    if ch.before is null then
      if exists (select 1 from public.leads l where l.contact_id = ch.contact_id)
         or exists (select 1 from public.contact_notes n where n.contact_id = ch.contact_id) then
        n_kept := n_kept + 1;
      else
        delete from public.contacts c where c.id = ch.contact_id and c.site_id = i.site_id;
        if found then n_removed := n_removed + 1; end if;
      end if;
    else
      update public.contacts c set
        name = ch.before->>'name', email = ch.before->>'email', phone = ch.before->>'phone', status = ch.before->>'status',
        tags = coalesce(array(select jsonb_array_elements_text(ch.before->'tags')), '{}'),
        follow_up_on = (ch.before->>'follow_up_on')::date
      where c.id = ch.contact_id and c.site_id = i.site_id;
      if found then n_restored := n_restored + 1; end if;
    end if;
  end loop;
  delete from private.import_changes x where x.import_id = p_import;
  update public.imports x set undone_at = now() where x.id = p_import;
  perform private.log_activity(i.site_id, 'import', format('Undid the import of %s: %s removed, %s put back, %s kept because they''d been used since',
    coalesce(i.file_name, 'a list'), n_removed, n_restored, n_kept));
  return query select n_removed, n_restored, n_kept;
end;
$$;

revoke all on function public.crm_import(uuid, uuid, jsonb, text, text), public.crm_import_done(uuid), public.crm_import_undo(uuid) from public, anon;
grant execute on function public.crm_import(uuid, uuid, jsonb, text, text), public.crm_import_done(uuid), public.crm_import_undo(uuid) to authenticated;
