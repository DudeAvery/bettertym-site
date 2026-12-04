-- Delete on request: when someone asks a client to forget them, an owner deletes their
-- customer profile, notes and every website message from the same email or phone, in one step.
-- Run with p_dry_run (the default) first to see what would go; the record kept says only
-- that a deletion happened and how much, never who.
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
    select l.contact_id, lower(nullif(trim(l.email), '')), nullif(regexp_replace(coalesce(l.phone, ''), '\D', '', 'g'), '')
      into v_contact, v_email, v_phone
    from public.leads l where l.id = p_lead and l.site_id = p_site;
    if not found then raise exception 'That message isn''t here anymore.' using errcode = 'P0002'; end if;
    v_contact := coalesce(p_contact, v_contact);
    v_emails := array_remove(array[v_email], null);
    v_phones := array_remove(array[v_phone], null);
  end if;
  if v_contact is not null then
    select lower(nullif(trim(c.email), '')), nullif(regexp_replace(coalesce(c.phone, ''), '\D', '', 'g'), '')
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
         or regexp_replace(coalesce(l.phone, ''), '\D', '', 'g') = any(v_phones));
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
         or regexp_replace(coalesce(l.phone, ''), '\D', '', 'g') = any(v_phones));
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
revoke all on function public.forget_person(uuid, uuid, uuid, boolean) from public, anon;
grant execute on function public.forget_person(uuid, uuid, uuid, boolean) to authenticated;
