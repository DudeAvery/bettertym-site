-- Rollback test for 20261207120000_request_responded.sql. Makes two stand-in client sites with
-- members and requests, runs request_mark_responded every way it can be called, and always ends by
-- raising its results, so nothing it does is kept.
do $$
declare
  v_a uuid; v_b uuid; v_staff uuid := (select user_id from public.staff limit 1);
  r_a1 uuid; r_a2 uuid; r_a3 uuid; r_b1 uuid; r_late uuid; v_n int; out text := '';
begin
  insert into public.sites (slug, name, notify_email) values ('zz-test-a', 'Test A', 'Office@TestA.example') returning id into v_a;
  insert into public.sites (slug, name, notify_email) values ('zz-test-b', 'Test B', 'office@testb.example') returning id into v_b;
  insert into public.site_members (site_id, user_id, email, role) values (v_a, v_staff, 'Joe@TestA.example', 'owner');
  insert into public.requests (site_id, user_id, body, created_at, notified_at) values (v_a, v_staff, 'A one', now() - interval '1 hour', now()) returning id into r_a1;
  insert into public.requests (site_id, user_id, body, status, created_at, notified_at) values (v_a, v_staff, 'A in progress', 'in_progress', now() - interval '1 hour', now()) returning id into r_a2;
  insert into public.requests (site_id, user_id, body, status, created_at, notified_at) values (v_a, v_staff, 'A done', 'done', now() - interval '1 hour', now()) returning id into r_a3;
  insert into public.requests (site_id, user_id, body, created_at, notified_at) values (v_b, v_staff, 'B one', now() - interval '1 hour', now()) returning id into r_b1;

  v_n := public.request_mark_responded('someone@gmail.com', array['joe@testa.example'], null);
  out := out || case when v_n = 0 and (select status from public.requests where id = r_a1) = 'open' then 'PASS' else 'FAIL' end || ' an email not from Better Tym changes nothing' || E'\n';
  v_n := public.request_mark_responded('portal@notify.bettertym.com', array['joe@testa.example'], null);
  out := out || case when v_n = 0 then 'PASS' else 'FAIL' end || ' the portal''s own emails don''t count' || E'\n';
  v_n := public.request_mark_responded('dude@bettertym.com', array['sam@bettertym.com'], null);
  out := out || case when v_n = 0 then 'PASS' else 'FAIL' end || ' Better Tym writing to itself changes nothing' || E'\n';
  v_n := public.request_mark_responded('dude@bettertym.com', array['stranger@example.com'], null);
  out := out || case when v_n = 0 then 'PASS' else 'FAIL' end || ' an email to someone who isn''t a client changes nothing' || E'\n';

  v_n := public.request_mark_responded('Dude@BetterTym.com', array['JOE@testa.example'], now() - interval '5 minutes');
  out := out || case when v_n = 1 then 'PASS' else 'FAIL' end || ' an email to a team member marks that site''s waiting request' || E'\n';
  out := out || case when (select status = 'responded' and responded_by = 'dude@bettertym.com' and responded_at <= now() - interval '4 minutes' from public.requests where id = r_a1) then 'PASS' else 'FAIL' end || ' records who answered and when the email went' || E'\n';
  out := out || case when (select status from public.requests where id = r_a2) = 'in_progress' and (select status from public.requests where id = r_a3) = 'done' then 'PASS' else 'FAIL' end || ' In progress and Done stay as they are' || E'\n';
  out := out || case when (select status from public.requests where id = r_b1) = 'open' then 'PASS' else 'FAIL' end || ' another client''s request is untouched' || E'\n';

  v_n := public.request_mark_responded('dude@bettertym.com', array['office@testb.example'], null);
  out := out || case when v_n = 1 and (select status from public.requests where id = r_b1) = 'responded' then 'PASS' else 'FAIL' end || ' an email to the site''s lead address counts too' || E'\n';

  insert into public.requests (site_id, user_id, body, created_at, notified_at) values (v_a, v_staff, 'A later', now(), now()) returning id into r_late;
  v_n := public.request_mark_responded('dude@bettertym.com', array['joe@testa.example'], now() - interval '30 minutes');
  out := out || case when v_n = 0 and (select status from public.requests where id = r_late) = 'open' then 'PASS' else 'FAIL' end || ' an email sent before a request was made doesn''t answer it' || E'\n';
  v_n := public.request_mark_responded('dude@bettertym.com', array['joe@testa.example'], now() + interval '2 days');
  out := out || case when v_n = 1 and (select responded_at <= now() from public.requests where id = r_late) then 'PASS' else 'FAIL' end || ' a future date is treated as now' || E'\n';

  begin
    update public.requests set status = 'bogus' where id = r_a1;
    out := out || 'FAIL only known statuses are allowed' || E'\n';
  exception when check_violation then
    out := out || 'PASS only known statuses are allowed' || E'\n';
  end;
  out := out || case when not has_function_privilege('anon', 'public.request_mark_responded(text, text[], timestamptz)', 'execute')
    and not has_function_privilege('authenticated', 'public.request_mark_responded(text, text[], timestamptz)', 'execute') then 'PASS' else 'FAIL' end || ' signed-in people and visitors can''t call it' || E'\n';
  raise exception 'ROLLBACK%', E'\n' || out;
end $$;
