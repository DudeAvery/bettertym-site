-- Lead alerts (web push): each person's devices, per-client switches, and the alert keys in Vault.

-- Per client: send alerts at all, and whether the lock screen shows the message text.
alter table public.sites
  add column alert_push boolean not null default true,
  add column alert_preview boolean not null default true;

create table public.push_subscriptions (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  endpoint text not null unique check (endpoint ~ '^https://' and char_length(endpoint) <= 1000),
  p256dh text not null check (char_length(p256dh) <= 200),
  auth text not null check (char_length(auth) <= 100),
  device text check (char_length(device) <= 120),
  created_at timestamptz not null default now(),
  last_sent_at timestamptz
);
create index push_subscriptions_user on public.push_subscriptions(user_id);
alter table public.push_subscriptions enable row level security;
revoke all on public.push_subscriptions from anon;
revoke insert, update on public.push_subscriptions from authenticated;
create policy "see own devices" on public.push_subscriptions for select to authenticated using (user_id = (select auth.uid()));
create policy "remove own devices" on public.push_subscriptions for delete to authenticated using (user_id = (select auth.uid()));

-- Turning alerts on for this device. A device belongs to whoever turned alerts on last,
-- so a shared phone never alerts someone who has signed out of it.
create or replace function public.push_register(p_endpoint text, p_p256dh text, p_auth text, p_device text)
returns uuid language plpgsql security definer set search_path = '' as $$
declare v uuid;
begin
  if auth.uid() is null then raise exception 'Sign in first.'; end if;
  delete from public.push_subscriptions where endpoint = p_endpoint;
  insert into public.push_subscriptions (user_id, endpoint, p256dh, auth, device)
  values (auth.uid(), p_endpoint, p_p256dh, p_auth, left(p_device, 120))
  returning id into v;
  return v;
end;
$$;
revoke all on function public.push_register(text, text, text, text) from public, anon;
grant execute on function public.push_register(text, text, text, text) to authenticated;

-- For the push function only (service role).
create or replace function public.push_targets(p_site uuid)
returns table (id uuid, endpoint text, p256dh text, auth text)
language sql stable security definer set search_path = '' as $$
  select s.id, s.endpoint, s.p256dh, s.auth
  from public.push_subscriptions s
  join public.site_members m on m.user_id = s.user_id and m.site_id = p_site;
$$;
create or replace function public.push_sent(p_ids uuid[]) returns void
language sql security definer set search_path = '' as $$
  update public.push_subscriptions set last_sent_at = now() where id = any(p_ids);
$$;
create or replace function public.push_gone(p_endpoint text) returns void
language sql security definer set search_path = '' as $$
  delete from public.push_subscriptions where endpoint = p_endpoint;
$$;
create or replace function public.push_vapid() returns table (public_key text, private_key text)
language sql stable security definer set search_path = '' as $$
  select (select decrypted_secret from vault.decrypted_secrets where name = 'vapid_public'),
         (select decrypted_secret from vault.decrypted_secrets where name = 'vapid_private');
$$;
create or replace function public.push_vapid_store(p_public text, p_private text) returns void
language plpgsql security definer set search_path = '' as $$
begin
  if exists (select 1 from vault.secrets where name = 'vapid_private') then return; end if;
  perform vault.create_secret(p_private, 'vapid_private', 'Better Tym lead alerts: web push private key');
  perform vault.create_secret(p_public, 'vapid_public', 'Better Tym lead alerts: web push public key');
exception when unique_violation then
  null; -- another request stored the keys first; keep theirs
end;
$$;
revoke all on function public.push_targets(uuid), public.push_sent(uuid[]), public.push_gone(text),
  public.push_vapid(), public.push_vapid_store(text, text) from public, anon, authenticated;
grant execute on function public.push_targets(uuid), public.push_sent(uuid[]), public.push_gone(text),
  public.push_vapid(), public.push_vapid_store(text, text) to service_role;
