-- Better Tym Portal, phase 1 core: sites, who can see them, leads and contacts.
create schema if not exists private;

create table public.sites (
  id uuid primary key default gen_random_uuid(),
  slug text not null unique check (slug ~ '^[a-z0-9-]{2,40}$'),
  name text not null,
  domain text,
  allowed_origins text[] not null default '{}',
  notify_email text,
  repo text,
  created_at timestamptz not null default now()
);

create table public.staff (
  user_id uuid primary key references auth.users(id) on delete cascade,
  created_at timestamptz not null default now()
);

create table public.site_members (
  site_id uuid not null references public.sites(id) on delete cascade,
  user_id uuid not null references auth.users(id) on delete cascade,
  role text not null default 'editor' check (role in ('owner', 'editor', 'viewer')),
  created_at timestamptz not null default now(),
  primary key (site_id, user_id)
);
create index site_members_user on public.site_members(user_id);

create table public.contacts (
  id uuid primary key default gen_random_uuid(),
  site_id uuid not null references public.sites(id) on delete cascade,
  name text check (char_length(name) <= 200),
  email text check (char_length(email) <= 320),
  phone text check (char_length(phone) <= 50),
  status text not null default 'new' check (status in ('new', 'contacted', 'customer', 'not_a_fit')),
  tags text[] not null default '{}',
  follow_up_on date,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (id, site_id)
);
create unique index contacts_site_email on public.contacts(site_id, lower(email)) where email is not null;
create index contacts_site_phone on public.contacts(site_id, (regexp_replace(phone, '\D', '', 'g'))) where phone is not null;

create table public.leads (
  id uuid primary key default gen_random_uuid(),
  site_id uuid not null references public.sites(id) on delete cascade,
  contact_id uuid,
  form text not null default 'contact',
  page text,
  name text,
  email text,
  phone text,
  message text,
  fields jsonb not null default '{}',
  is_spam boolean not null default false,
  handled boolean not null default false,
  created_at timestamptz not null default now(),
  foreign key (contact_id, site_id) references public.contacts(id, site_id) on delete set null (contact_id)
);
create index leads_site_time on public.leads(site_id, created_at desc);
create index leads_contact on public.leads(contact_id);

create table public.contact_notes (
  id uuid primary key default gen_random_uuid(),
  site_id uuid not null,
  contact_id uuid not null,
  author_id uuid references auth.users(id) on delete set null default auth.uid(),
  body text not null check (char_length(body) between 1 and 5000),
  created_at timestamptz not null default now(),
  foreign key (contact_id, site_id) references public.contacts(id, site_id) on delete cascade
);
create index contact_notes_contact on public.contact_notes(contact_id);

create table public.publishes (
  id uuid primary key default gen_random_uuid(),
  site_id uuid not null references public.sites(id) on delete cascade,
  user_id uuid references auth.users(id) on delete set null default auth.uid(),
  summary text not null,
  commit_sha text,
  created_at timestamptz not null default now()
);
create index publishes_site_time on public.publishes(site_id, created_at desc);

create table public.requests (
  id uuid primary key default gen_random_uuid(),
  site_id uuid not null references public.sites(id) on delete cascade,
  user_id uuid references auth.users(id) on delete set null default auth.uid(),
  body text not null check (char_length(body) between 1 and 5000),
  status text not null default 'open' check (status in ('open', 'in_progress', 'done')),
  created_at timestamptz not null default now()
);
create index requests_site_time on public.requests(site_id, created_at desc);

-- Who may see or edit a site
create or replace function private.is_staff() returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.staff where user_id = (select auth.uid()));
$$;
create or replace function private.site_role(p_site uuid) returns text
language sql stable security definer set search_path = '' as $$
  select role from public.site_members where site_id = p_site and user_id = (select auth.uid());
$$;
create or replace function private.can_view(p_site uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select private.is_staff() or private.site_role(p_site) is not null;
$$;
create or replace function private.can_edit(p_site uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select private.is_staff() or coalesce(private.site_role(p_site) in ('owner', 'editor'), false);
$$;
revoke all on all functions in schema private from public, anon;
grant usage on schema private to authenticated;
grant execute on all functions in schema private to authenticated;

create or replace function private.touch_updated_at() returns trigger
language plpgsql set search_path = '' as $$
begin new.updated_at := now(); return new; end;
$$;
create trigger contacts_touch before update on public.contacts
for each row execute function private.touch_updated_at();

-- Row-level rules: every table locked, then opened per role
alter table public.sites enable row level security;
alter table public.staff enable row level security;
alter table public.site_members enable row level security;
alter table public.contacts enable row level security;
alter table public.leads enable row level security;
alter table public.contact_notes enable row level security;
alter table public.publishes enable row level security;
alter table public.requests enable row level security;

revoke all on public.sites, public.staff, public.site_members, public.contacts, public.leads,
  public.contact_notes, public.publishes, public.requests from anon;

create policy "members see their sites" on public.sites for select to authenticated using (private.can_view(id));
create policy "staff manage sites" on public.sites for all to authenticated using (private.is_staff()) with check (private.is_staff());

create policy "see own staff row" on public.staff for select to authenticated using (user_id = (select auth.uid()) or private.is_staff());

create policy "see memberships" on public.site_members for select to authenticated
  using (user_id = (select auth.uid()) or private.is_staff() or private.site_role(site_id) = 'owner');
create policy "staff manage memberships" on public.site_members for all to authenticated
  using (private.is_staff()) with check (private.is_staff());

create policy "view contacts" on public.contacts for select to authenticated using (private.can_view(site_id));
create policy "add contacts" on public.contacts for insert to authenticated with check (private.can_edit(site_id));
create policy "edit contacts" on public.contacts for update to authenticated using (private.can_edit(site_id)) with check (private.can_edit(site_id));
create policy "staff delete contacts" on public.contacts for delete to authenticated using (private.is_staff());
revoke update on public.contacts from authenticated;
grant update (name, email, phone, status, tags, follow_up_on) on public.contacts to authenticated;

create policy "view leads" on public.leads for select to authenticated using (private.can_view(site_id));
create policy "mark leads" on public.leads for update to authenticated using (private.can_edit(site_id)) with check (private.can_edit(site_id));
create policy "staff delete leads" on public.leads for delete to authenticated using (private.is_staff());
revoke insert, update on public.leads from authenticated;
grant update (handled, is_spam, contact_id) on public.leads to authenticated;

create policy "view notes" on public.contact_notes for select to authenticated using (private.can_view(site_id));
create policy "add notes" on public.contact_notes for insert to authenticated
  with check (private.can_edit(site_id) and author_id = (select auth.uid()));
create policy "edit own notes" on public.contact_notes for update to authenticated
  using (author_id = (select auth.uid()) or private.is_staff()) with check (private.can_edit(site_id));
create policy "delete own notes" on public.contact_notes for delete to authenticated
  using (author_id = (select auth.uid()) or private.is_staff());

create policy "view publishes" on public.publishes for select to authenticated using (private.can_view(site_id));
create policy "log publishes" on public.publishes for insert to authenticated
  with check (private.can_edit(site_id) and user_id = (select auth.uid()));
revoke update, delete on public.publishes from authenticated;

create policy "view requests" on public.requests for select to authenticated using (private.can_view(site_id));
create policy "ask Better Tym" on public.requests for insert to authenticated
  with check (private.can_edit(site_id) and user_id = (select auth.uid()));
create policy "staff update requests" on public.requests for update to authenticated using (private.is_staff()) with check (private.is_staff());

-- Saving a form submission: only the form endpoint (service role) may call this
create or replace function public.record_lead(
  p_site_slug text, p_form text, p_page text, p_name text, p_email text, p_phone text,
  p_message text, p_fields jsonb, p_is_spam boolean
) returns table (lead_id uuid, contact_id uuid, is_new_contact boolean)
language plpgsql security definer set search_path = '' as $$
declare
  v_site uuid;
  v_contact uuid;
  v_new boolean := false;
  v_lead uuid;
  v_name text := nullif(left(trim(coalesce(p_name, '')), 200), '');
  v_email text := nullif(left(lower(trim(coalesce(p_email, ''))), 320), '');
  v_phone text := nullif(left(trim(coalesce(p_phone, '')), 50), '');
  v_digits text := nullif(regexp_replace(coalesce(p_phone, ''), '\D', '', 'g'), '');
begin
  select id into v_site from public.sites where slug = p_site_slug;
  if v_site is null then
    raise exception 'unknown site %', p_site_slug;
  end if;

  if not p_is_spam then
    if v_email is not null then
      select c.id into v_contact from public.contacts c where c.site_id = v_site and lower(c.email) = v_email limit 1;
    end if;
    if v_contact is null and v_digits is not null and length(v_digits) >= 7 then
      select c.id into v_contact from public.contacts c
      where c.site_id = v_site and c.phone is not null and regexp_replace(c.phone, '\D', '', 'g') = v_digits limit 1;
    end if;
    if v_contact is null and (v_email is not null or v_phone is not null) then
      insert into public.contacts (site_id, name, email, phone)
      values (v_site, v_name, v_email, v_phone)
      on conflict (site_id, lower(email)) where email is not null
      do update set updated_at = now()
      returning id, (xmax = 0) into v_contact, v_new;
    elsif v_contact is not null then
      update public.contacts c
      set name = coalesce(c.name, v_name), email = coalesce(c.email, v_email), phone = coalesce(c.phone, v_phone)
      where c.id = v_contact;
    end if;
  end if;

  insert into public.leads (site_id, contact_id, form, page, name, email, phone, message, fields, is_spam)
  values (v_site, v_contact, coalesce(nullif(left(p_form, 60), ''), 'contact'), left(p_page, 500), v_name, v_email, v_phone,
          left(p_message, 5000), coalesce(p_fields, '{}'::jsonb), p_is_spam)
  returning id into v_lead;

  return query select v_lead, v_contact, v_new;
end;
$$;
revoke all on function public.record_lead(text, text, text, text, text, text, text, jsonb, boolean) from public, anon, authenticated;
grant execute on function public.record_lead(text, text, text, text, text, text, text, jsonb, boolean) to service_role;

-- The pilot site
insert into public.sites (slug, name, domain, allowed_origins, notify_email, repo)
values ('bettertym', 'Better Tym', 'bettertym.com', array['https://bettertym.com', 'https://www.bettertym.com'],
        'dude@bettertym.com', 'DudeAvery/bettertym-site');
