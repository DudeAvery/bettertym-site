-- Where each site's content lives, and plan details shown in the portal
alter table public.sites
  add column branch text not null default 'source',
  add column content_path text not null default 'content/home.yml',
  add column fields_path text not null default 'content/fields.yml',
  add column template_path text not null default 'templates/home.html',
  add column live_url text,
  add column plan text,
  add column edits_per_month int;
update public.sites set live_url = 'https://bettertym.com/', plan = 'Better Tym' where slug = 'bettertym';

alter table public.site_members add column email text;
alter table public.publishes
  add column user_email text,
  add column kind text not null default 'publish' check (kind in ('publish', 'restore'));

-- Invites: the only way a new person gets a login
create table public.invites (
  id uuid primary key default gen_random_uuid(),
  email text not null check (email = lower(email) and char_length(email) between 3 and 320),
  site_id uuid references public.sites(id) on delete cascade,
  role text not null default 'editor' check (role in ('owner', 'editor', 'viewer')),
  is_staff boolean not null default false,
  invited_by uuid references auth.users(id) on delete set null default auth.uid(),
  created_at timestamptz not null default now(),
  used_at timestamptz,
  check (is_staff or site_id is not null)
);
create index invites_email on public.invites(email) where used_at is null;
alter table public.invites enable row level security;
revoke all on public.invites from anon;
create policy "staff manage invites" on public.invites for all to authenticated
  using (private.is_staff()) with check (private.is_staff());

-- Sign-in rate limit: 5 emails per address per hour
create table private.login_requests (
  email text not null,
  created_at timestamptz not null default now()
);
create index login_requests_email_time on private.login_requests(email, created_at);

create or replace function public.portal_login_allowed(p_email text) returns boolean
language plpgsql security definer set search_path = '' as $$
declare v_count int;
begin
  delete from private.login_requests where created_at < now() - interval '1 day';
  select count(*) into v_count from private.login_requests
   where email = lower(trim(p_email)) and created_at > now() - interval '1 hour';
  if v_count >= 5 then return false; end if;
  insert into private.login_requests(email) values (lower(trim(p_email)));
  return true;
end;
$$;

create or replace function public.portal_user_id(p_email text) returns uuid
language sql stable security definer set search_path = '' as $$
  select id from auth.users where lower(email) = lower(trim(p_email)) limit 1;
$$;

create or replace function public.portal_accept_invites(p_user uuid, p_email text) returns integer
language plpgsql security definer set search_path = '' as $$
declare r record; n int := 0;
begin
  for r in select * from public.invites where email = lower(trim(p_email)) and used_at is null loop
    if r.is_staff then
      insert into public.staff(user_id) values (p_user) on conflict do nothing;
    end if;
    if r.site_id is not null then
      insert into public.site_members(site_id, user_id, role, email)
      values (r.site_id, p_user, r.role, lower(trim(p_email)))
      on conflict (site_id, user_id) do update set role = excluded.role, email = excluded.email;
    end if;
    update public.invites set used_at = now() where id = r.id;
    n := n + 1;
  end loop;
  return n;
end;
$$;

create or replace function public.portal_has_access(p_user uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.staff where user_id = p_user)
      or exists (select 1 from public.site_members where user_id = p_user);
$$;

revoke all on function public.portal_login_allowed(text), public.portal_user_id(text),
  public.portal_accept_invites(uuid, text), public.portal_has_access(uuid) from public, anon, authenticated;
grant execute on function public.portal_login_allowed(text), public.portal_user_id(text),
  public.portal_accept_invites(uuid, text), public.portal_has_access(uuid) to service_role;

-- What the signed-in person can see and do
create or replace function public.my_access(p_site uuid) returns text
language sql stable security definer set search_path = '' as $$
  select case when private.is_staff() then 'staff' else private.site_role(p_site) end;
$$;

create or replace function public.my_sites() returns table (
  id uuid, slug text, name text, live_url text, role text, plan text, edits_per_month int
)
language sql stable security definer set search_path = '' as $$
  select s.id, s.slug, s.name, s.live_url,
         case when private.is_staff() then 'staff' else m.role end,
         s.plan, s.edits_per_month
  from public.sites s
  left join public.site_members m on m.site_id = s.id and m.user_id = (select auth.uid())
  where private.is_staff() or m.user_id is not null
  order by s.name;
$$;
revoke all on function public.my_access(uuid), public.my_sites() from public, anon;
grant execute on function public.my_access(uuid), public.my_sites() to authenticated, service_role;

-- You: staff, and owner of bettertym.com
insert into public.invites (email, site_id, role, is_staff)
select 'dude@bettertym.com', id, 'owner', true from public.sites where slug = 'bettertym';

-- For testing the services from inside the database
create extension if not exists http with schema extensions;
