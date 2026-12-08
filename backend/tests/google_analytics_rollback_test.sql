-- Rollback test for 20261207140000_google_analytics.sql. Always ends by raising its results.
do $$
declare
  v_site uuid := (select id from public.sites where slug = 'bettertym');
  v_staff uuid := (select user_id from public.staff limit 1);
  v text; out text := '';
begin
  perform set_config('request.jwt.claims', json_build_object('sub', v_staff, 'role', 'authenticated')::text, true);
  perform set_config('request.jwt.claim.sub', v_staff::text, true);
  v := public.site_google_analytics(v_site, '  g-ab12cd34ef ');
  out := out || case when v = 'G-AB12CD34EF' and (select google_analytics from public.sites where id = v_site) = 'G-AB12CD34EF' then 'PASS' else 'FAIL' end || ' saves the ID, tidied to capitals' || E'\n';
  begin
    perform public.site_google_analytics(v_site, 'UA-12345-1');
    out := out || 'FAIL an old Universal Analytics ID is refused' || E'\n';
  exception when invalid_parameter_value then out := out || 'PASS an old Universal Analytics ID is refused' || E'\n';
  end;
  begin
    perform public.site_google_analytics(v_site, 'G-AB12"><script>');
    out := out || 'FAIL anything that isn''t an ID is refused' || E'\n';
  exception when invalid_parameter_value then out := out || 'PASS anything that isn''t an ID is refused' || E'\n';
  end;
  out := out || case when (select google_analytics from public.sites where id = v_site) = 'G-AB12CD34EF' then 'PASS' else 'FAIL' end || ' a refused change leaves the saved ID alone' || E'\n';
  v := public.site_google_analytics(v_site, '');
  out := out || case when v is null and (select google_analytics from public.sites where id = v_site) is null then 'PASS' else 'FAIL' end || ' empty turns it off' || E'\n';
  begin
    update public.sites set google_analytics = 'nope' where id = v_site;
    out := out || 'FAIL the table itself only takes real IDs' || E'\n';
  exception when check_violation then out := out || 'PASS the table itself only takes real IDs' || E'\n';
  end;
  perform set_config('request.jwt.claims', json_build_object('sub', gen_random_uuid(), 'role', 'authenticated')::text, true);
  perform set_config('request.jwt.claim.sub', '00000000-0000-4000-8000-000000000002', true);
  begin
    perform public.site_google_analytics(v_site, 'G-AB12CD34EF');
    out := out || 'FAIL someone who isn''t the owner can''t change it' || E'\n';
  exception when insufficient_privilege then out := out || 'PASS someone who isn''t the owner can''t change it' || E'\n';
  end;
  out := out || case when not has_function_privilege('anon', 'public.site_google_analytics(uuid, text)', 'execute') then 'PASS' else 'FAIL' end || ' visitors can''t call it' || E'\n';
  raise exception 'ROLLBACK%', E'\n' || out;
end $$;
