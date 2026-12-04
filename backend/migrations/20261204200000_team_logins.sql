-- Team logins: owners add and manage their own people, and a role for working leads
-- without touching the website. Plus an activity record owners and Better Tym can check.
--
--                        Owner  Website & leads  Leads & customers  View only
-- See leads, customers     ✓          ✓                 ✓              ✓
-- Work leads, customers    ✓          ✓                 ✓
-- Edit the website         ✓          ✓
-- Team, export, import,    ✓
-- delete on request

alter table public.site_members drop constraint site_members_role_check;
alter table public.site_members add constraint site_members_role_check check (role in ('owner', 'editor', 'leads', 'viewer'));
alter table public.invites drop constraint invites_role_check;
alter table public.invites add constraint invites_role_check check (role in ('owner', 'editor', 'leads', 'viewer'));

-- Per client: may owners add and remove their own people? Better Tym staff always can.
alter table public.sites add column team_on boolean not null default true;

create or replace function private.can_work(p_site uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select private.is_staff() or coalesce(private.site_role(p_site) in ('owner', 'editor', 'leads'), false);
$$;
create or replace function private.is_owner(p_site uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select private.is_staff() or coalesce(private.site_role(p_site) = 'owner', false);
$$;
revoke all on function private.can_work(uuid), private.is_owner(uuid) from public, anon;
grant execute on function private.can_work(uuid), private.is_owner(uuid) to authenticated;

-- Working leads and customers: owners, website editors and the new leads role.
alter policy "add contacts" on public.contacts with check (private.can_work(site_id));
alter policy "edit contacts" on public.contacts using (private.can_work(site_id)) with check (private.can_work(site_id));
alter policy "mark leads" on public.leads using (private.can_work(site_id)) with check (private.can_work(site_id));
alter policy "add notes" on public.contact_notes with check (private.can_work(site_id) and author_id = (select auth.uid()));
alter policy "edit own notes" on public.contact_notes with check (private.can_work(site_id));

-- What happened, and who did it: team changes, imports, exports, deletions on request.
-- Never holds the personal details of a customer.
create table public.activity_log (
  id bigint generated always as identity primary key,
  site_id uuid not null references public.sites(id) on delete cascade,
  user_id uuid references auth.users(id) on delete set null,
  user_email text,
  kind text not null check (kind in ('team', 'import', 'export', 'delete')),
  summary text not null check (char_length(summary) <= 300),
  created_at timestamptz not null default now()
);
create index activity_log_site_time on public.activity_log(site_id, created_at desc);
create index activity_log_user on public.activity_log(user_id);
alter table public.activity_log enable row level security;
revoke all on public.activity_log from anon;
revoke insert, update, delete on public.activity_log from authenticated;
create policy "owners see activity" on public.activity_log for select to authenticated using (private.is_owner(site_id));

create or replace function private.log_activity(p_site uuid, p_kind text, p_summary text) returns void
language sql security definer set search_path = '' as $$
  insert into public.activity_log (site_id, user_id, user_email, kind, summary)
  values (p_site, (select auth.uid()), (select u.email from auth.users u where u.id = (select auth.uid())), p_kind, left(p_summary, 300));
$$;
revoke all on function private.log_activity(uuid, text, text) from public, anon, authenticated;

create or replace function private.role_words(p_role text) returns text
language sql immutable set search_path = '' as $$
  select case p_role when 'owner' then 'Owner' when 'editor' then 'Website & leads'
                     when 'leads' then 'Leads & customers' when 'viewer' then 'View only' else p_role end;
$$;

-- Only owners (and Better Tym staff) manage a team; owners only when the client has it switched on.
create or replace function private.team_guard(p_site uuid) returns void
language plpgsql stable security definer set search_path = '' as $$
begin
  if not private.is_owner(p_site) then
    raise exception 'Only an owner can change who has access.' using errcode = '42501';
  end if;
  if not private.is_staff() and not coalesce((select s.team_on from public.sites s where s.id = p_site), false) then
    raise exception 'Ask Better Tym to add or remove people for this site.' using errcode = '42501';
  end if;
end;
$$;
revoke all on function private.team_guard(uuid) from public, anon, authenticated;

create or replace function public.team_members(p_site uuid)
returns table (user_id uuid, email text, role text, added_at timestamptz, last_sign_in_at timestamptz, is_me boolean)
language sql stable security definer set search_path = '' as $$
  select m.user_id, coalesce(m.email, u.email::text), m.role, m.created_at, u.last_sign_in_at, m.user_id = (select auth.uid())
  from public.site_members m
  left join auth.users u on u.id = m.user_id
  where m.site_id = p_site and private.is_owner(p_site)
  order by (m.role = 'owner') desc, coalesce(m.email, u.email::text);
$$;

create or replace function public.team_pending(p_site uuid)
returns table (id uuid, email text, role text, created_at timestamptz)
language sql stable security definer set search_path = '' as $$
  select i.id, i.email, i.role, i.created_at from public.invites i
  where i.site_id = p_site and i.used_at is null and not i.is_staff and private.is_owner(p_site)
  order by i.created_at desc;
$$;

-- Adds someone. The portal then asks the sign-in service to email them, which turns the invite into access.
create or replace function public.team_invite(p_site uuid, p_email text, p_role text) returns text
language plpgsql security definer set search_path = '' as $$
declare
  v_email text := lower(trim(coalesce(p_email, '')));
  v_user uuid;
  v_n int;
begin
  perform private.team_guard(p_site);
  if v_email !~ '^[^\s@]+@[^\s@]+\.[^\s@]+$' or char_length(v_email) > 320 then
    raise exception 'That email address doesn''t look right.' using errcode = '22023';
  end if;
  if p_role is null or p_role not in ('owner', 'editor', 'leads', 'viewer') then
    raise exception 'Pick what they can do.' using errcode = '22023';
  end if;
  select u.id into v_user from auth.users u where lower(u.email) = v_email limit 1;
  if v_user is not null and exists (select 1 from public.site_members m where m.site_id = p_site and m.user_id = v_user) then
    return 'already';
  end if;
  select count(*) into v_n from public.site_members m where m.site_id = p_site;
  if v_n >= 25 then
    raise exception 'A site can have up to 25 people. Remove someone first, or ask Better Tym.' using errcode = '54000';
  end if;
  select count(*) into v_n from public.invites i where i.site_id = p_site and i.created_at > now() - interval '1 day';
  if v_n >= 20 and not private.is_staff() then
    raise exception 'That''s a lot of invites for one day. Try again tomorrow.' using errcode = '54000';
  end if;
  delete from public.invites i where i.site_id = p_site and i.email = v_email and i.used_at is null;
  insert into public.invites (email, site_id, role, is_staff, invited_by) values (v_email, p_site, p_role, false, auth.uid());
  perform private.log_activity(p_site, 'team', format('Added %s (%s)', v_email, private.role_words(p_role)));
  return 'invited';
end;
$$;

-- Every site keeps at least one owner.
create or replace function private.last_owner(p_site uuid, p_user uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.site_members m where m.site_id = p_site and m.user_id = p_user and m.role = 'owner')
     and (select count(*) from public.site_members m where m.site_id = p_site and m.role = 'owner') = 1;
$$;
revoke all on function private.last_owner(uuid, uuid) from public, anon, authenticated;

create or replace function public.team_set_role(p_site uuid, p_user uuid, p_role text) returns void
language plpgsql security definer set search_path = '' as $$
declare v_email text; v_old text;
begin
  perform private.team_guard(p_site);
  if p_role is null or p_role not in ('owner', 'editor', 'leads', 'viewer') then
    raise exception 'Pick what they can do.' using errcode = '22023';
  end if;
  select m.email, m.role into v_email, v_old from public.site_members m where m.site_id = p_site and m.user_id = p_user;
  if not found then raise exception 'That person isn''t on this site anymore.' using errcode = 'P0002'; end if;
  if v_old = p_role then return; end if;
  if p_role <> 'owner' and private.last_owner(p_site, p_user) then
    raise exception 'Every site needs an owner. Make someone else an owner first.' using errcode = '23514';
  end if;
  update public.site_members m set role = p_role where m.site_id = p_site and m.user_id = p_user;
  perform private.log_activity(p_site, 'team', format('Changed %s from %s to %s', coalesce(v_email, 'someone'), private.role_words(v_old), private.role_words(p_role)));
end;
$$;

create or replace function public.team_remove(p_site uuid, p_user uuid) returns void
language plpgsql security definer set search_path = '' as $$
declare v_email text;
begin
  perform private.team_guard(p_site);
  select m.email into v_email from public.site_members m where m.site_id = p_site and m.user_id = p_user;
  if not found then return; end if;
  if private.last_owner(p_site, p_user) then
    raise exception 'Every site needs an owner. Make someone else an owner first.' using errcode = '23514';
  end if;
  delete from public.site_members m where m.site_id = p_site and m.user_id = p_user;
  delete from public.invites i where i.site_id = p_site and i.email = v_email and i.used_at is null;
  perform private.log_activity(p_site, 'team', format('Removed %s', coalesce(v_email, 'someone')));
end;
$$;

create or replace function public.team_cancel(p_site uuid, p_invite uuid) returns void
language plpgsql security definer set search_path = '' as $$
declare v_email text;
begin
  perform private.team_guard(p_site);
  delete from public.invites i where i.id = p_invite and i.site_id = p_site and i.used_at is null and not i.is_staff
  returning i.email into v_email;
  if v_email is not null then perform private.log_activity(p_site, 'team', format('Cancelled the invite for %s', v_email)); end if;
end;
$$;

-- An owner downloading the site's leads or customers is recorded too.
create or replace function public.note_export(p_site uuid, p_summary text) returns void
language plpgsql security definer set search_path = '' as $$
begin
  if not private.is_owner(p_site) then raise exception 'Only an owner can export.' using errcode = '42501'; end if;
  perform private.log_activity(p_site, 'export', p_summary);
end;
$$;

revoke all on function public.team_members(uuid), public.team_pending(uuid), public.team_invite(uuid, text, text),
  public.team_set_role(uuid, uuid, text), public.team_remove(uuid, uuid), public.team_cancel(uuid, uuid),
  public.note_export(uuid, text) from public, anon;
grant execute on function public.team_members(uuid), public.team_pending(uuid), public.team_invite(uuid, text, text),
  public.team_set_role(uuid, uuid, text), public.team_remove(uuid, uuid), public.team_cancel(uuid, uuid),
  public.note_export(uuid, text) to authenticated;
