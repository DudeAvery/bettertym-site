-- Facebook Page connections.
-- A site's owner (or Better Tym) connects the client's Facebook Page from the portal. The Page's
-- access token lives in Supabase Vault, never in a table people can read. Members only see which
-- Page is connected. Better Tym then adds the feed to the client's website.
--
-- Connecting is two steps on purpose: Facebook's sign-in hands the Pages to a "pending" record,
-- and the same signed-in portal user must pick and confirm one. So a sign-in link someone else
-- started can never attach a stranger's Page to their site.

alter table public.activity_log drop constraint activity_log_kind_check;
alter table public.activity_log add constraint activity_log_kind_check
  check (kind in ('team', 'import', 'export', 'delete', 'facebook'));

-- What members can see: which Page is connected, and when.
create table public.site_facebook (
  site_id uuid primary key references public.sites(id) on delete cascade,
  page_id text not null,
  page_name text not null,
  page_picture text,
  connected_by uuid references auth.users(id) on delete set null,
  connected_by_email text,
  connected_at timestamptz not null default now()
);
create index site_facebook_connected_by on public.site_facebook(connected_by);
alter table public.site_facebook enable row level security;
revoke all on public.site_facebook from anon;
revoke insert, update, delete on public.site_facebook from authenticated;
create policy "members see their facebook connection" on public.site_facebook
  for select to authenticated using (private.can_view(site_id));

-- The Page token for each connected site, as a pointer into Vault.
create table private.facebook_tokens (
  site_id uuid primary key references public.sites(id) on delete cascade,
  secret_id uuid not null
);

-- Pages offered by a Facebook sign-in, waiting for the portal user to pick one (30 minutes).
create table private.facebook_pending (
  id uuid primary key default gen_random_uuid(),
  site_id uuid not null references public.sites(id) on delete cascade,
  user_id uuid not null references auth.users(id) on delete cascade,
  pages jsonb not null, -- [{ "id", "name", "picture", "secret_id" }]
  created_at timestamptz not null default now()
);
create index facebook_pending_site on private.facebook_pending(site_id);
create index facebook_pending_user on private.facebook_pending(user_id);

-- Removing a token row (disconnect, a new connection, or the site being deleted) removes the secret too.
create or replace function private.facebook_drop_secret() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  delete from vault.secrets where id = old.secret_id;
  return old;
end;
$$;
create trigger facebook_tokens_drop_secret after delete on private.facebook_tokens
  for each row execute function private.facebook_drop_secret();

create or replace function private.facebook_drop_pending(p_pending private.facebook_pending) returns void
language plpgsql security definer set search_path = '' as $$
begin
  delete from vault.secrets where id in (select (x ->> 'secret_id')::uuid from jsonb_array_elements(p_pending.pages) x);
  delete from private.facebook_pending where id = p_pending.id;
end;
$$;

create or replace function private.facebook_sweep() returns void
language plpgsql security definer set search_path = '' as $$
declare r private.facebook_pending;
begin
  for r in select * from private.facebook_pending where created_at < now() - interval '30 minutes' loop
    perform private.facebook_drop_pending(r);
  end loop;
end;
$$;

-- Can the signed-in person connect or disconnect this site's Page? Owners and Better Tym.
create or replace function public.facebook_can_connect(p_site uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select private.is_owner(p_site);
$$;

-- Called by the facebook-connect function (service key only) after Facebook's sign-in.
-- p_pages: [{ "id", "name", "picture", "token" }]. Tokens go straight into Vault.
create or replace function public.facebook_pending_create(p_site uuid, p_user uuid, p_pages jsonb) returns uuid
language plpgsql security definer set search_path = '' as $$
declare v_id uuid; v_pages jsonb := '[]'::jsonb; p jsonb; v_secret uuid;
begin
  perform private.facebook_sweep();
  if not (exists (select 1 from public.staff where user_id = p_user)
          or exists (select 1 from public.site_members where site_id = p_site and user_id = p_user and role = 'owner')) then
    raise exception 'Only the site''s owner can connect Facebook.' using errcode = '42501';
  end if;
  if jsonb_typeof(p_pages) <> 'array' or jsonb_array_length(p_pages) = 0 then
    raise exception 'No Facebook Pages to connect.' using errcode = '22023';
  end if;
  for p in select * from jsonb_array_elements(p_pages) limit 50 loop
    if coalesce(p ->> 'id', '') = '' or coalesce(p ->> 'token', '') = '' then continue; end if;
    v_secret := vault.create_secret(p ->> 'token', null, 'Better Tym: Facebook Page token (pending)');
    v_pages := v_pages || jsonb_build_object('id', p ->> 'id', 'name', left(coalesce(p ->> 'name', 'Facebook Page'), 200),
                                             'picture', left(p ->> 'picture', 2000), 'secret_id', v_secret);
  end loop;
  insert into private.facebook_pending (site_id, user_id, pages) values (p_site, p_user, v_pages) returning id into v_id;
  return v_id;
end;
$$;

-- The portal asks which Pages it may offer. Only the person who signed in to Facebook sees them.
create or replace function public.facebook_pending_pages(p_pending uuid)
returns table (site_id uuid, page_id text, page_name text, page_picture text)
language sql stable security definer set search_path = '' as $$
  select f.site_id, x ->> 'id', x ->> 'name', x ->> 'picture'
  from private.facebook_pending f, jsonb_array_elements(f.pages) x
  where f.id = p_pending and f.user_id = (select auth.uid())
    and f.created_at > now() - interval '30 minutes' and private.is_owner(f.site_id);
$$;

-- The portal user picks one Page. It replaces any Page connected before.
create or replace function public.facebook_choose(p_pending uuid, p_page text) returns text
language plpgsql security definer set search_path = '' as $$
declare f private.facebook_pending; v_page jsonb; v_email text;
begin
  select * into f from private.facebook_pending
  where id = p_pending and user_id = (select auth.uid()) and created_at > now() - interval '30 minutes';
  if not found then
    raise exception 'This Facebook sign-in has expired. Click Connect Facebook again.' using errcode = '22023';
  end if;
  if not private.is_owner(f.site_id) then
    raise exception 'Only the site''s owner can connect Facebook.' using errcode = '42501';
  end if;
  select x into v_page from jsonb_array_elements(f.pages) x where x ->> 'id' = p_page;
  if v_page is null then raise exception 'That Page wasn''t part of this sign-in.' using errcode = '22023'; end if;

  -- Keep the chosen token: take it out of the pending list so it isn't deleted with the rest.
  update private.facebook_pending set pages = (select coalesce(jsonb_agg(x), '[]'::jsonb) from jsonb_array_elements(f.pages) x where x ->> 'id' <> p_page)
  where id = f.id returning * into f;
  perform vault.update_secret((v_page ->> 'secret_id')::uuid, new_description => 'Better Tym: Facebook Page token');

  delete from private.facebook_tokens where site_id = f.site_id; -- the old secret goes with it
  insert into private.facebook_tokens (site_id, secret_id) values (f.site_id, (v_page ->> 'secret_id')::uuid);
  select u.email into v_email from auth.users u where u.id = (select auth.uid());
  insert into public.site_facebook (site_id, page_id, page_name, page_picture, connected_by, connected_by_email, connected_at)
  values (f.site_id, v_page ->> 'id', v_page ->> 'name', v_page ->> 'picture', (select auth.uid()), v_email, now())
  on conflict (site_id) do update set page_id = excluded.page_id, page_name = excluded.page_name, page_picture = excluded.page_picture,
    connected_by = excluded.connected_by, connected_by_email = excluded.connected_by_email, connected_at = excluded.connected_at;

  perform private.facebook_drop_pending(f);
  perform private.log_activity(f.site_id, 'facebook', format('Connected the Facebook Page %s', v_page ->> 'name'));
  return v_page ->> 'name';
end;
$$;

create or replace function public.facebook_disconnect(p_site uuid) returns void
language plpgsql security definer set search_path = '' as $$
declare v_name text;
begin
  if not private.is_owner(p_site) then
    raise exception 'Only the site''s owner can disconnect Facebook.' using errcode = '42501';
  end if;
  delete from public.site_facebook where site_id = p_site returning page_name into v_name;
  delete from private.facebook_tokens where site_id = p_site;
  if v_name is not null then
    perform private.log_activity(p_site, 'facebook', format('Disconnected the Facebook Page %s', v_name));
  end if;
end;
$$;

-- The feed function (service key only) gets a site's Page token by the site's slug.
create or replace function public.facebook_token(p_site text)
returns table (site_id uuid, page_name text, token text)
language sql stable security definer set search_path = '' as $$
  select s.id, f.page_name, d.decrypted_secret
  from public.sites s
  join private.facebook_tokens t on t.site_id = s.id
  join public.site_facebook f on f.site_id = s.id
  join vault.decrypted_secrets d on d.id = t.secret_id
  where s.slug = p_site;
$$;

revoke all on function private.facebook_drop_secret(), private.facebook_drop_pending(private.facebook_pending),
  private.facebook_sweep() from public, anon, authenticated;
revoke all on function public.facebook_pending_create(uuid, uuid, jsonb), public.facebook_token(text) from public, anon, authenticated;
grant execute on function public.facebook_pending_create(uuid, uuid, jsonb), public.facebook_token(text) to service_role;
revoke all on function public.facebook_can_connect(uuid), public.facebook_pending_pages(uuid),
  public.facebook_choose(uuid, text), public.facebook_disconnect(uuid) from public, anon;
grant execute on function public.facebook_can_connect(uuid), public.facebook_pending_pages(uuid),
  public.facebook_choose(uuid, text), public.facebook_disconnect(uuid) to authenticated;
