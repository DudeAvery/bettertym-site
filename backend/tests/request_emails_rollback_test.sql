-- Rollback test for 20261207110000_request_emails.sql. Runs as one DO block and always ends by
-- raising its results, so nothing it does is kept (the pg_net call it queues is rolled back too).
do $$
declare
  v_site uuid := (select id from public.sites where slug = 'bettertym');
  v_user uuid := (select user_id from public.staff limit 1);
  v_id uuid; v_q int; v_q2 int; v_n int; r record; out text := '';
begin
  select count(*) into v_q from net.http_request_queue;
  insert into public.requests (site_id, user_id, body) values (v_site, v_user, 'TEST please add my Facebook posts') returning id into v_id;
  select count(*) into v_q2 from net.http_request_queue;
  out := out || case when v_q2 = v_q + 1 then 'PASS' else 'FAIL' end || ' a new request asks for its email' || E'\n';
  select count(*) into v_n from net.http_request_queue where convert_from(body, 'utf8')::jsonb = jsonb_build_object('action','request','id',v_id) and url like '%/functions/v1/mail';
  out := out || case when v_n = 1 then 'PASS' else 'FAIL' end || ' the ask names the mail function and this request' || E'\n';
  select count(*) into v_n from public.request_email_waiting() w where w = v_id;
  out := out || case when v_n = 0 then 'PASS' else 'FAIL' end || ' a brand-new request is left to the instant email for a minute' || E'\n';
  select * into r from public.request_email_claim(v_id);
  out := out || case when r.id = v_id and r.site_slug = 'bettertym' and array_length(r.staff_emails,1) >= 1 and r.asked_by is not null then 'PASS' else 'FAIL' end || ' claim gives the request, site, asker and staff' || E'\n';
  select count(*) into v_n from public.request_email_claim(v_id);
  out := out || case when v_n = 0 then 'PASS' else 'FAIL' end || ' a second claim gets nothing' || E'\n';
  perform public.request_email_release(v_id);
  select count(*) into v_n from public.request_email_claim(v_id);
  out := out || case when v_n = 1 then 'PASS' else 'FAIL' end || ' released, it can be claimed again' || E'\n';
  update public.requests set notified_at = null, created_at = now() - interval '2 minutes' where id = v_id;
  select count(*) into v_n from public.request_email_waiting() w where w = v_id;
  out := out || case when v_n = 1 then 'PASS' else 'FAIL' end || ' an unsent request over a minute old is picked up by the reminders run' || E'\n';
  update public.requests set notified_at = null, created_at = now() - interval '2 days' where id = v_id;
  select count(*) into v_n from public.request_email_claim(v_id);
  out := out || case when v_n = 0 then 'PASS' else 'FAIL' end || ' a request over a day old is never emailed' || E'\n';
  select count(*) into v_n from public.request_email_claim('00000000-0000-4000-8000-000000000000');
  out := out || case when v_n = 0 then 'PASS' else 'FAIL' end || ' an unknown id gets nothing' || E'\n';
  out := out || case when not has_function_privilege('anon', 'public.request_email_claim(uuid)', 'execute') and not has_function_privilege('authenticated', 'public.request_email_claim(uuid)', 'execute')
    and not has_function_privilege('authenticated', 'public.request_email_release(uuid)', 'execute') and not has_function_privilege('anon', 'public.request_email_waiting()', 'execute') then 'PASS' else 'FAIL' end || ' signed-in people and visitors can''t call these' || E'\n';
  raise exception 'ROLLBACK%', E'\n' || out;
end $$;
