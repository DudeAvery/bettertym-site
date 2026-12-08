-- Time on page is total time over page views (a page reports again, with only the new time and
-- newly reached sections, when someone comes back to it), so a return visit doesn't pull the average down.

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
      -- A page reports time again if someone comes back to it, so this is total time over page views.
      'avg_seconds', (select round(coalesce(sum(seconds) filter (where kind = 'engaged'), 0)::numeric / nullif(count(*) filter (where kind = 'pageview'), 0)) from cur),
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
