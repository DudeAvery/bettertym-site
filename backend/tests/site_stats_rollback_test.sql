-- Rollback test for 20261207130000_site_stats.sql. Reports a few made-up visits, reads the summary as
-- Better Tym staff and as an outsider, runs the cleanup, and always ends by raising its results,
-- so nothing it does is kept.
do $$
declare
  v_site uuid := (select id from public.sites where slug = 'bettertym');
  v_staff uuid := (select user_id from public.staff limit 1);
  v_n int; v_j jsonb; v_v1 text; v_v2 text; out text := '';
  v_batch jsonb := jsonb_build_array(
    jsonb_build_object('k', 'pageview', 'p', '/', 'en', true, 'src', 'Facebook', 'rh', 'm.facebook.com', 'd', 'phone', 'c', 'spring'),
    jsonb_build_object('k', 'pageview', 'p', '/', 'en', false, 'd', 'phone'),
    jsonb_build_object('k', 'click', 'p', '/', 'l', 'Call 330-555-0100', 'ck', 'call', 'sec', 'Contact', 'd', 'phone'),
    jsonb_build_object('k', 'click', 'p', '/', 'l', 'Our spring menu is here', 'ck', 'facebook-post', 'sec', 'Facebook', 'd', 'phone'),
    jsonb_build_object('k', 'form_start', 'p', '/', 'l', 'Contact form', 'd', 'phone'),
    jsonb_build_object('k', 'form_submit', 'p', '/', 'l', 'Contact form', 'd', 'phone'),
    jsonb_build_object('k', 'engaged', 'p', '/', 's', 95, 'sc', 80, 'seen', jsonb_build_array('Top of page', 'Pricing', 'Contact'), 'd', 'phone'),
    jsonb_build_object('k', 'hack', 'p', '/'),
    jsonb_build_object('k', 'pageview', 'en', 'maybe', 'l', repeat('x', 500), 'd', 'toaster'));
begin
  -- Counts below assume Better Tym has no real stats yet in the last 14 days; run it on a copy otherwise.
  if exists (select 1 from public.stat_events where site_id = v_site and at > now() - interval '14 days') then
    raise exception 'Better Tym already has stats; run this on a copy of the database.';
  end if;
  v_n := public.stats_ingest(v_site, '203.0.113.7', 'Mozilla/5.0 Test', v_batch);
  out := out || case when v_n = 8 then 'PASS' else 'FAIL' end || ' saves the known kinds, drops the unknown one (' || v_n || ')' || E'\n';
  select count(distinct visitor) into v_n from public.stat_events where site_id = v_site;
  out := out || case when v_n = 1 then 'PASS' else 'FAIL' end || ' one browser on one day is one visitor' || E'\n';
  select visitor into v_v1 from public.stat_events where site_id = v_site limit 1;
  out := out || case when v_v1 ~ '^[0-9a-f]{16}$' and v_v1 !~ '203' then 'PASS' else 'FAIL' end || ' the visitor is a one-way code, no IP kept' || E'\n';
  out := out || case when not exists (select 1 from public.stat_events where site_id = v_site and (label like '%203.0.113.7%' or ref_host like '%203.0.113%')) then 'PASS' else 'FAIL' end || ' the IP isn''t stored anywhere' || E'\n';
  select (select length(label) from public.stat_events where site_id = v_site and label like 'xxx%'), (select device from public.stat_events where site_id = v_site and label like 'xxx%') into v_n, v_v2;
  out := out || case when v_n = 80 and v_v2 is null then 'PASS' else 'FAIL' end || ' long text is cut and an unknown device is dropped' || E'\n';
  out := out || case when (select entry from public.stat_events where site_id = v_site and label like 'xxx%') = false then 'PASS' else 'FAIL' end || ' a garbled visit flag counts as not a new visit' || E'\n';
  perform public.stats_ingest(v_site, '198.51.100.9', 'Mozilla/5.0 Other', jsonb_build_array(jsonb_build_object('k', 'pageview', 'p', '/', 'en', true, 'd', 'desktop')));
  select count(distinct visitor) into v_n from public.stat_events where site_id = v_site;
  out := out || case when v_n = 2 then 'PASS' else 'FAIL' end || ' another browser is another visitor' || E'\n';

  -- Read it as Better Tym staff.
  perform set_config('request.jwt.claims', json_build_object('sub', v_staff, 'role', 'authenticated')::text, true);
  perform set_config('request.jwt.claim.sub', v_staff::text, true);
  v_j := public.stats_summary(v_site, 7);
  out := out || case when (v_j->'totals'->>'visitors')::int = 2 and (v_j->'totals'->>'visits')::int = 2 and (v_j->'totals'->>'pageviews')::int = 4 then 'PASS' else 'FAIL' end
    || ' totals: 2 visitors, 2 visits, 4 page views (' || (v_j->>'totals') || ')' || E'\n';
  out := out || case when (v_j->'totals'->>'contact_clicks')::int = 1 and (v_j->'totals'->>'form_starts')::int = 1 and (v_j->'totals'->>'avg_seconds')::int = 24 then 'PASS' else 'FAIL' end || ' contact clicks, form starts, and time on page (95 s over 4 page views)' || E'\n';
  out := out || case when v_j->'sources' @> '[{"source": "Facebook", "visits": 1}, {"source": "Direct", "visits": 1}]' then 'PASS' else 'FAIL' end || ' sources: Facebook and Direct (' || (v_j->>'sources') || ')' || E'\n';
  out := out || case when (v_j->'facebook'->>'visits')::int = 1 and (v_j->'facebook'->>'post_clicks')::int = 1 then 'PASS' else 'FAIL' end || ' Facebook: visits and post clicks' || E'\n';
  out := out || case when v_j->'sections'->0->>'section' = 'Top of page' and jsonb_array_length(v_j->'sections') = 3 and (v_j->>'engaged')::int = 1 then 'PASS' else 'FAIL' end || ' sections reached, in page order' || E'\n';
  out := out || case when v_j->'clicks' @> '[{"label": "Call 330-555-0100", "kind": "call", "section": "Contact", "clicks": 1}]' then 'PASS' else 'FAIL' end || ' top clicks with kind and section' || E'\n';
  out := out || case when v_j->'forms' @> '[{"form": "Contact form", "started": 1, "sent": 1}]' then 'PASS' else 'FAIL' end || ' forms: started and sent' || E'\n';
  out := out || case when v_j->'devices' @> '[{"device": "phone", "visits": 1}, {"device": "desktop", "visits": 1}]' then 'PASS' else 'FAIL' end || ' devices' || E'\n';
  out := out || case when v_j->'campaigns' @> '[{"campaign": "spring", "visits": 1}]' and v_j->'referrers' @> '[{"site": "m.facebook.com", "visits": 1}]' then 'PASS' else 'FAIL' end || ' campaigns and referring sites' || E'\n';
  out := out || case when jsonb_array_length(v_j->'daily') = 7 and (v_j->'daily'->6->>'visitors')::int = 2 then 'PASS' else 'FAIL' end || ' one row per day, today last' || E'\n';

  -- Turned off for the plan: staff still see it.
  update public.sites set stats_on = false where id = v_site;
  v_j := public.stats_summary(v_site, 7);
  out := out || case when v_j is not null then 'PASS' else 'FAIL' end || ' staff see stats even when the plan doesn''t include them' || E'\n';

  -- Someone with no access.
  perform set_config('request.jwt.claims', json_build_object('sub', gen_random_uuid(), 'role', 'authenticated')::text, true);
  perform set_config('request.jwt.claim.sub', '00000000-0000-4000-8000-000000000001', true);
  begin
    v_j := public.stats_summary(v_site, 7);
    out := out || 'FAIL someone not on the site can''t read its stats' || E'\n';
  exception when insufficient_privilege then
    out := out || 'PASS someone not on the site can''t read its stats' || E'\n';
  end;

  out := out || case when not has_function_privilege('anon', 'public.stats_summary(uuid, integer)', 'execute')
    and not has_function_privilege('anon', 'public.stats_ingest(uuid, text, text, jsonb)', 'execute')
    and not has_function_privilege('authenticated', 'public.stats_ingest(uuid, text, text, jsonb)', 'execute')
    and not has_table_privilege('authenticated', 'public.stat_events', 'select')
    and not has_table_privilege('anon', 'public.stat_events', 'insert') then 'PASS' else 'FAIL' end || ' visitors and signed-in people can''t read raw rows or write directly' || E'\n';

  -- Cleanup: old rows and old salts go.
  update public.stat_events set at = now() - interval '401 days' where site_id = v_site and kind = 'click';
  insert into private.stat_salts (day, salt) values ((now() at time zone 'utc')::date - 5, '\x00') on conflict do nothing;
  perform private.stats_cleanup();
  out := out || case when not exists (select 1 from public.stat_events where site_id = v_site and kind = 'click')
    and exists (select 1 from public.stat_events where site_id = v_site and kind = 'pageview') then 'PASS' else 'FAIL' end || ' cleanup removes stats over 400 days old, keeps the rest' || E'\n';
  out := out || case when not exists (select 1 from private.stat_salts where day < (now() at time zone 'utc')::date - 1)
    and exists (select 1 from private.stat_salts where day = (now() at time zone 'utc')::date) then 'PASS' else 'FAIL' end || ' cleanup forgets old salts, keeps today''s' || E'\n';
  out := out || case when exists (select 1 from cron.job where jobname = 'stats-cleanup') then 'PASS' else 'FAIL' end || ' the nightly cleanup is scheduled' || E'\n';
  raise exception 'ROLLBACK%', E'\n' || out;
end $$;
