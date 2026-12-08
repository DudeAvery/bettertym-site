-- Website stats, built in. A small script on each client site (bettertym.com/stats.js) reports
-- page views, where visits came from, clicks, form use, how far people scroll and how long they stay.
-- The `stats` function checks each report and hands it to stats_ingest.
--
-- Privacy: no cookies and no IP addresses are kept. A visitor is counted with a one-way code made from
-- that day's random salt, the site, the visitor's IP and browser. Each salt is deleted after a day, so
-- codes can't be tied back to anyone or linked from one day to the next.
-- Clients see their stats in the portal when their plan includes it (sites.stats_on, the top plan);
-- Better Tym staff see every site's. Nobody reads the raw rows; the portal asks stats_summary.

alter table public.sites add column if not exists stats_on boolean not null default false;
update public.sites set stats_on = true where slug = 'bettertym';

create table if not exists public.stat_events (
  id bigint generated always as identity primary key,
  site_id uuid not null references public.sites(id) on delete cascade,
  at timestamptz not null default now(),
  visitor text not null,                       -- that day's one-way code (see above)
  kind text not null check (kind in ('pageview', 'click', 'form_start', 'form_submit', 'engaged')),
  path text,                                   -- page, like "/" or "/menu"
  entry boolean not null default false,        -- the first page of a visit
  source text,                                 -- where a visit came from: Facebook, Google, Direct...
  ref_host text,                               -- the referring website, for visits
  campaign text,                               -- utm_campaign, when a link had one
  device text check (device in ('phone', 'tablet', 'desktop')),
  label text,                                  -- what was clicked, or the form's name
  click_kind text,                             -- call, email, text, directions, facebook, facebook-post, social, outbound, link, button
  section text,                                -- the part of the page it happened in
  seconds integer,                             -- engaged: seconds the page was on screen
  scroll integer,                              -- engaged: how far down they scrolled, in percent
  seen text[]                                  -- engaged: the parts of the page they reached
);
create index if not exists stat_events_site_at on public.stat_events (site_id, at);
alter table public.stat_events enable row level security;
revoke all on public.stat_events from anon, authenticated;
-- No policies: only the functions below read or write it.

create table if not exists private.stat_salts (day date primary key, salt bytea not null);
revoke all on private.stat_salts from public, anon, authenticated;

-- Save a batch of reports from one page (the `stats` function only, after its checks).
create or replace function public.stats_ingest(p_site uuid, p_ip text, p_ua text, p_events jsonb)
returns integer language plpgsql security definer set search_path = '' as $$
declare
  v_day date := (now() at time zone 'utc')::date;
  v_salt bytea;
  v_visitor text;
  v_n integer;
begin
  if p_site is null or jsonb_typeof(p_events) <> 'array' then return 0; end if;
  insert into private.stat_salts (day, salt) values (v_day, extensions.gen_random_bytes(32)) on conflict (day) do nothing;
  select salt into v_salt from private.stat_salts where day = v_day;
  v_visitor := left(encode(extensions.digest(v_salt || convert_to(p_site::text || '|' || coalesce(p_ip, '') || '|' || coalesce(p_ua, ''), 'utf8'), 'sha256'), 'hex'), 16);

  insert into public.stat_events (site_id, visitor, kind, path, entry, source, ref_host, campaign, device, label, click_kind, section, seconds, scroll, seen)
  select p_site, v_visitor, e->>'k',
    left(nullif(e->>'p', ''), 200),
    coalesce(e->>'en' = 'true', false) and e->>'k' = 'pageview',
    case when e->>'k' = 'pageview' and e->>'en' = 'true' then left(coalesce(nullif(e->>'src', ''), 'Direct'), 40) end,
    case when e->>'k' = 'pageview' and e->>'en' = 'true' then left(nullif(e->>'rh', ''), 100) end,
    left(nullif(e->>'c', ''), 100),
    case when e->>'d' in ('phone', 'tablet', 'desktop') then e->>'d' end,
    left(nullif(e->>'l', ''), 80),
    left(nullif(e->>'ck', ''), 20),
    left(nullif(e->>'sec', ''), 60),
    case when e->>'k' = 'engaged' and (e->>'s') ~ '^\d{1,6}$' then least((e->>'s')::integer, 1800) end,
    case when e->>'k' = 'engaged' and (e->>'sc') ~ '^\d{1,3}$' then least((e->>'sc')::integer, 100) end,
    case when e->>'k' = 'engaged' and jsonb_typeof(e->'seen') = 'array' then
      (select array_agg(left(x, 60)) from (select jsonb_array_elements_text(e->'seen') x limit 30) z) end
  from (select value as e from jsonb_array_elements(p_events) limit 50) q
  where e->>'k' in ('pageview', 'click', 'form_start', 'form_submit', 'engaged');
  get diagnostics v_n = row_count;
  return v_n;
end $$;
revoke all on function public.stats_ingest(uuid, text, text, jsonb) from public, anon, authenticated;
grant execute on function public.stats_ingest(uuid, text, text, jsonb) to service_role;

-- Everything the portal's Stats page shows, for the last p_days days (in the site's time zone),
-- with the period before it for comparison. For the site's people when their plan includes stats,
-- and for Better Tym staff.
create or replace function public.stats_summary(p_site uuid, p_days integer default 30)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare
  v_tz text;
  v_on boolean;
  v_days integer := greatest(1, least(coalesce(p_days, 30), 400));
  v_from timestamptz;
  v_prev timestamptz;
  v_out jsonb;
begin
  select coalesce(timezone, 'America/New_York'), stats_on into v_tz, v_on from public.sites where id = p_site;
  if v_tz is null or not private.can_view(p_site) or not (coalesce(v_on, false) or private.is_staff()) then
    raise exception 'Website stats aren''t on for this site.' using errcode = '42501';
  end if;
  v_from := ((now() at time zone v_tz)::date - (v_days - 1))::timestamp at time zone v_tz;
  v_prev := v_from - make_interval(days => v_days);

  with ev as (
    select * from public.stat_events where site_id = p_site and at >= v_prev
  ), cur as (select * from ev where at >= v_from),
  pre as (select * from ev where at < v_from),
  totals as (
    select jsonb_build_object(
      'visitors', (select count(distinct visitor) from cur),
      'visits', (select count(*) from cur where kind = 'pageview' and entry),
      'pageviews', (select count(*) from cur where kind = 'pageview'),
      'avg_seconds', (select round(avg(seconds)) from cur where kind = 'engaged' and seconds > 0),
      'contact_clicks', (select count(*) from cur where kind = 'click' and click_kind in ('call', 'email', 'text', 'directions')),
      'form_starts', (select count(*) from cur where kind = 'form_start'),
      'leads', (select count(*) from public.leads l where l.site_id = p_site and not l.is_spam and l.created_at >= v_from),
      'prev', jsonb_build_object(
        'visitors', (select count(distinct visitor) from pre),
        'visits', (select count(*) from pre where kind = 'pageview' and entry),
        'pageviews', (select count(*) from pre where kind = 'pageview'),
        'contact_clicks', (select count(*) from pre where kind = 'click' and click_kind in ('call', 'email', 'text', 'directions')),
        'leads', (select count(*) from public.leads l where l.site_id = p_site and not l.is_spam and l.created_at >= v_prev and l.created_at < v_from))
    ) as j
  ), days as (
    select coalesce(jsonb_agg(jsonb_build_object('day', d.day::date, 'visitors', coalesce(x.visitors, 0), 'visits', coalesce(x.visits, 0), 'pageviews', coalesce(x.pageviews, 0)) order by d.day::date), '[]')
      as j
    from generate_series((v_from at time zone v_tz)::date, (now() at time zone v_tz)::date, interval '1 day') d(day)
    left join (
      select (at at time zone v_tz)::date as day, count(distinct visitor) as visitors,
        count(*) filter (where kind = 'pageview' and entry) as visits, count(*) filter (where kind = 'pageview') as pageviews
      from cur group by 1
    ) x on x.day = d.day::date
  ), sources as (
    select coalesce(jsonb_agg(jsonb_build_object('source', source, 'visits', n) order by n desc, source), '[]') as j
    from (select coalesce(source, 'Direct') as source, count(*) as n from cur where kind = 'pageview' and entry group by 1) s
  ), refs as (
    select coalesce(jsonb_agg(jsonb_build_object('site', ref_host, 'visits', n) order by n desc, ref_host), '[]') as j
    from (select ref_host, count(*) as n from cur where kind = 'pageview' and entry and ref_host is not null group by 1 order by 2 desc limit 10) s
  ), campaigns as (
    select coalesce(jsonb_agg(jsonb_build_object('campaign', campaign, 'visits', n) order by n desc), '[]') as j
    from (select campaign, count(*) as n from cur where kind = 'pageview' and entry and campaign is not null group by 1 order by 2 desc limit 10) s
  ), pages as (
    select coalesce(jsonb_agg(jsonb_build_object('path', path, 'views', n) order by n desc, path), '[]') as j
    from (select coalesce(path, '/') as path, count(*) as n from cur where kind = 'pageview' group by 1 order by 2 desc limit 10) s
  ), engaged as (
    select count(*) as n from cur where kind = 'engaged'
  ), sections as (
    select coalesce(jsonb_agg(jsonb_build_object('section', sec, 'reached', n) order by first_seen), '[]') as j
    from (select sec, count(*) as n, min(pos) as first_seen
          from cur, unnest(seen) with ordinality as u(sec, pos) where kind = 'engaged' group by sec) s
  ), clicks as (
    select coalesce(jsonb_agg(jsonb_build_object('label', label, 'kind', click_kind, 'section', section, 'clicks', n) order by n desc, label), '[]') as j
    from (select coalesce(label, '(no label)') as label, click_kind, section, count(*) as n
          from cur where kind = 'click' group by 1, 2, 3 order by 4 desc limit 20) s
  ), forms as (
    select coalesce(jsonb_agg(jsonb_build_object('form', label, 'started', st, 'sent', sb) order by st desc), '[]') as j
    from (select coalesce(label, 'Form') as label, count(*) filter (where kind = 'form_start') as st, count(*) filter (where kind = 'form_submit') as sb
          from cur where kind in ('form_start', 'form_submit') group by 1) s
  ), devices as (
    select coalesce(jsonb_agg(jsonb_build_object('device', device, 'visits', n) order by n desc), '[]') as j
    from (select coalesce(device, 'desktop') as device, count(*) as n from cur where kind = 'pageview' and entry group by 1) s
  ), fb as (
    select jsonb_build_object(
      'visits', count(*) filter (where kind = 'pageview' and entry and source = 'Facebook'),
      'post_clicks', count(*) filter (where kind = 'click' and click_kind = 'facebook-post'),
      'page_clicks', count(*) filter (where kind = 'click' and click_kind = 'facebook')) as j
    from cur
  )
  select jsonb_build_object(
    'days', v_days, 'tz', v_tz,
    'from', (v_from at time zone v_tz)::date, 'to', (now() at time zone v_tz)::date,
    'first_event', (select min(at) from public.stat_events where site_id = p_site),
    'totals', (select j from totals), 'daily', (select j from days), 'sources', (select j from sources),
    'referrers', (select j from refs), 'campaigns', (select j from campaigns), 'pages', (select j from pages),
    'engaged', (select n from engaged), 'sections', (select j from sections), 'clicks', (select j from clicks),
    'forms', (select j from forms), 'devices', (select j from devices), 'facebook', (select j from fb)
  ) into v_out;
  return v_out;
end $$;
revoke all on function public.stats_summary(uuid, integer) from public, anon;
grant execute on function public.stats_summary(uuid, integer) to authenticated, service_role;

-- Keep 400 days of stats; forget each day's salt the day after.
create or replace function private.stats_cleanup()
returns void language sql security definer set search_path = '' as $$
  delete from public.stat_events where at < now() - interval '400 days';
  delete from private.stat_salts where day < (now() at time zone 'utc')::date - 1;
$$;
select cron.unschedule('stats-cleanup') where exists (select 1 from cron.job where jobname = 'stats-cleanup');
select cron.schedule('stats-cleanup', '23 4 * * *', 'select private.stats_cleanup()');
