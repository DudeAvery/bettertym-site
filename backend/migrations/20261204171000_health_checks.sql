-- Hourly health check: the `health` function checks the form service, the portal and each
-- client site, records the results here, and emails Better Tym when something changes.

create table private.health (
  key text primary key,          -- 'form-service', 'portal' or 'site:<slug>'
  label text not null,
  ok boolean not null,
  detail text not null,
  checked_at timestamptz not null default now(),
  changed_at timestamptz not null default now()
);

-- At most one run every 5 minutes, however often the function is called.
create table private.health_runs (id int primary key default 1 check (id = 1), last_run timestamptz not null);
insert into private.health_runs (id, last_run) values (1, '2000-01-01');

create or replace function public.health_begin() returns boolean
language plpgsql security definer set search_path = '' as $$
begin
  update private.health_runs set last_run = now() where id = 1 and last_run < now() - interval '5 minutes';
  return found;
end;
$$;

-- Saves a result and returns the previous one (null the first time), so alerts go out only on changes.
create or replace function public.health_record(p_key text, p_label text, p_ok boolean, p_detail text) returns boolean
language plpgsql security definer set search_path = '' as $$
declare prev boolean;
begin
  select h.ok into prev from private.health h where h.key = p_key;
  insert into private.health as h (key, label, ok, detail) values (p_key, p_label, p_ok, p_detail)
  on conflict (key) do update set label = excluded.label, ok = excluded.ok, detail = excluded.detail, checked_at = now(),
    changed_at = case when h.ok is distinct from excluded.ok then now() else h.changed_at end;
  return prev;
end;
$$;
revoke all on function public.health_begin(), public.health_record(text, text, boolean, text) from public, anon, authenticated;
grant execute on function public.health_begin(), public.health_record(text, text, boolean, text) to service_role;

-- For the Admin screen.
create or replace function public.admin_health() returns table (
  key text, label text, ok boolean, detail text, checked_at timestamptz, changed_at timestamptz
)
language sql stable security definer set search_path = '' as $$
  select h.key, h.label, h.ok, h.detail, h.checked_at, h.changed_at
  from private.health h
  where private.is_staff()
  order by h.ok, h.key;
$$;
revoke all on function public.admin_health() from public, anon;
grant execute on function public.admin_health() to authenticated;

-- Run it at 7 minutes past every hour.
create extension if not exists pg_net with schema extensions;
create extension if not exists pg_cron with schema pg_catalog;
select cron.schedule('health-check', '7 * * * *', $cron$
  select net.http_post(
    url := 'https://zrwveutuuikapjspmpoq.supabase.co/functions/v1/health',
    body := '{}'::jsonb,
    headers := '{"Content-Type": "application/json"}'::jsonb,
    timeout_milliseconds := 120000
  );
$cron$);
