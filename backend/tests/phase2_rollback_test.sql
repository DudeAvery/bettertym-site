-- Rollback test for phase 2 (team, import, delete on request, reminders, thank-you limits).
-- Paste into the Supabase SQL editor: it raises its results as an error, so nothing is kept.
do $t$
declare
  out text := '';
  s uuid := gen_random_uuid();
  o uuid := gen_random_uuid(); l uuid := gen_random_uuid(); v uuid := gen_random_uuid(); e uuid := gen_random_uuid(); x uuid := gen_random_uuid();
  c1 uuid; c2 uuid; c3 uuid; imp uuid; r record; ok boolean; n int; txt text;
begin
  insert into auth.users (id, email, aud, role) values
    (o, 'owner@test.example', 'authenticated', 'authenticated'), (l, 'leads@test.example', 'authenticated', 'authenticated'),
    (v, 'viewer@test.example', 'authenticated', 'authenticated'), (e, 'editor@test.example', 'authenticated', 'authenticated'),
    (x, 'outsider@test.example', 'authenticated', 'authenticated');
  insert into public.sites (id, slug, name) values (s, 'zz-test-site', 'Test Site');
  insert into public.site_members (site_id, user_id, role, email) values
    (s, o, 'owner', 'owner@test.example'), (s, l, 'leads', 'leads@test.example'), (s, v, 'viewer', 'viewer@test.example'), (s, e, 'editor', 'editor@test.example');
  insert into public.contacts (id, site_id, name, email, phone, status, tags) values
    (gen_random_uuid(), s, 'Dana Miller', 'dana@example.com', '330-555-0142', 'new', '{baker}') returning id into c1;
  insert into public.contacts (site_id, name, email, phone, status) values (s, null, null, '(216) 555-0199', 'contacted') returning id into c2;
  insert into public.leads (site_id, contact_id, name, email, phone, message) values (s, c1, 'Dana Miller', 'dana@example.com', '330-555-0142', 'hi');
  insert into public.leads (site_id, name, email, message, is_spam) values (s, 'Dana', 'DANA@example.com', 'spam copy', true);
  insert into public.leads (site_id, name, phone, message) values (s, 'D', '+1 330 555 0142', 'by phone');
  insert into public.leads (site_id, name, email, message) values (s, 'Someone Else', 'else@example.com', 'keep me');
  insert into public.contact_notes (site_id, contact_id, author_id, body) values (s, c1, o, 'note one'), (s, c1, o, 'note two');

  -- ===== as the leads-only teammate =====
  perform set_config('request.jwt.claims', json_build_object('sub', l, 'role', 'authenticated')::text, true);
  execute 'set local role authenticated';
  begin insert into public.contacts (site_id, name) values (s, 'Walk-in'); out := out || 'PASS leads role can add a customer' || chr(10);
  exception when others then out := out || 'FAIL leads role can add a customer: ' || sqlerrm || chr(10); end;
  update public.leads set handled = true where site_id = s and email = 'else@example.com';
  get diagnostics n = row_count; out := out || case when n = 1 then 'PASS' else 'FAIL' end || ' leads role can mark a lead handled' || chr(10);
  begin insert into public.contact_notes (site_id, contact_id, body) values (s, c1, 'from leads'); out := out || 'PASS leads role can add a note' || chr(10);
  exception when others then out := out || 'FAIL leads role note: ' || sqlerrm || chr(10); end;
  begin insert into public.contact_notes (site_id, contact_id, body, import_id) values (s, c1, 'sneaky', null); out := out || 'FAIL a note can be tied to an import from outside' || chr(10);
  exception when insufficient_privilege then out := out || 'PASS notes can''t be tied to an import from outside' || chr(10); end;
  begin insert into public.publishes (site_id, summary) values (s, 'x'); out := out || 'FAIL leads role can publish' || chr(10);
  exception when others then out := out || 'PASS leads role can''t publish the website' || chr(10); end;
  select count(*) into n from public.team_members(s); out := out || case when n = 0 then 'PASS' else 'FAIL' end || ' leads role can''t see the team list' || chr(10);
  begin perform public.team_invite(s, 'new@test.example', 'viewer'); out := out || 'FAIL leads role can invite' || chr(10);
  exception when insufficient_privilege then out := out || 'PASS leads role can''t invite' || chr(10); end;
  begin perform public.forget_person(s, c1, null, false); out := out || 'FAIL leads role can delete a person' || chr(10);
  exception when insufficient_privilege then out := out || 'PASS leads role can''t delete a person' || chr(10); end;
  begin perform public.crm_import(s, null, '[]'::jsonb); out := out || 'FAIL leads role can import' || chr(10);
  exception when insufficient_privilege then out := out || 'PASS leads role can''t import' || chr(10); end;
  begin perform public.note_export(s, 'x'); out := out || 'FAIL leads role export logged' || chr(10);
  exception when insufficient_privilege then out := out || 'PASS only owners export' || chr(10); end;
  select count(*) into n from public.activity_log; out := out || case when n = 0 then 'PASS' else 'FAIL' end || ' leads role can''t read the activity record' || chr(10);
  execute 'reset role';

  -- ===== as view-only =====
  perform set_config('request.jwt.claims', json_build_object('sub', v, 'role', 'authenticated')::text, true);
  execute 'set local role authenticated';
  begin insert into public.contacts (site_id, name) values (s, 'Nope'); out := out || 'FAIL viewer can add a customer' || chr(10);
  exception when insufficient_privilege then out := out || 'PASS viewer can''t add a customer' || chr(10); end;
  update public.leads set handled = true where site_id = s and email = 'dana@example.com';
  get diagnostics n = row_count; out := out || case when n = 0 then 'PASS' else 'FAIL' end || ' viewer can''t mark leads' || chr(10);
  -- reminders are personal
  insert into public.reminder_prefs (site_id, follow_ups) values (s, true);
  out := out || 'PASS anyone with access can turn on their own reminders' || chr(10);
  begin insert into public.reminder_prefs (user_id, site_id, weekly) values (o, s, true); out := out || 'FAIL can set someone else''s reminders' || chr(10);
  exception when insufficient_privilege then out := out || 'PASS can''t set someone else''s reminders' || chr(10); end;
  execute 'reset role';

  -- ===== outsider =====
  perform set_config('request.jwt.claims', json_build_object('sub', x, 'role', 'authenticated')::text, true);
  execute 'set local role authenticated';
  begin insert into public.reminder_prefs (site_id, weekly) values (s, true); out := out || 'FAIL outsider can sign up for a site''s reminders' || chr(10);
  exception when insufficient_privilege then out := out || 'PASS outsider can''t sign up for a site''s reminders' || chr(10); end;
  execute 'reset role';

  -- ===== as the owner =====
  perform set_config('request.jwt.claims', json_build_object('sub', o, 'role', 'authenticated')::text, true);
  execute 'set local role authenticated';
  select count(*) into n from public.team_members(s); out := out || case when n = 4 then 'PASS' else 'FAIL' end || ' owner sees the team (' || n || ')' || chr(10);
  txt := public.team_invite(s, ' New.Person@Test.example ', 'leads');
  out := out || case when txt = 'invited' then 'PASS' else 'FAIL' end || ' owner invites someone' || chr(10);
  select count(*) into n from public.team_pending(s) where email = 'new.person@test.example' and role = 'leads';
  out := out || case when n = 1 then 'PASS' else 'FAIL' end || ' the invite is waiting, email tidied' || chr(10);
  txt := public.team_invite(s, 'leads@test.example', 'owner');
  out := out || case when txt = 'already' then 'PASS' else 'FAIL' end || ' inviting a current member says they''re already here' || chr(10);
  begin perform public.team_invite(s, 'not-an-email', 'viewer'); out := out || 'FAIL bad email accepted' || chr(10);
  exception when others then out := out || 'PASS a bad email is refused' || chr(10); end;
  begin perform public.team_set_role(s, o, 'viewer'); out := out || 'FAIL the only owner can step down' || chr(10);
  exception when check_violation then out := out || 'PASS the only owner can''t step down' || chr(10); end;
  begin perform public.team_remove(s, o); out := out || 'FAIL the only owner can be removed' || chr(10);
  exception when check_violation then out := out || 'PASS the only owner can''t be removed' || chr(10); end;
  perform public.team_set_role(s, e, 'owner');
  perform public.team_set_role(s, o, 'editor');
  out := out || 'PASS with a second owner, the first can step down' || chr(10);
  begin perform public.team_remove(s, v); out := out || 'FAIL a former owner can still manage the team' || chr(10);
  exception when insufficient_privilege then out := out || 'PASS stepping down takes away team access right away' || chr(10); end;
  perform set_config('request.jwt.claims', json_build_object('sub', e, 'role', 'authenticated')::text, true);
  perform public.team_set_role(s, o, 'owner');
  perform public.team_set_role(s, e, 'editor');
  perform set_config('request.jwt.claims', json_build_object('sub', o, 'role', 'authenticated')::text, true);
  perform public.team_remove(s, v);
  select count(*) into n from public.site_members where site_id = s and user_id = v; out := out || case when n = 0 then 'PASS' else 'FAIL' end || ' owner removes someone' || chr(10);
  select count(*) into n from public.activity_log where site_id = s and kind = 'team'; out := out || case when n = 6 then 'PASS' else 'FAIL' end || ' team changes are recorded (' || n || ')' || chr(10);

  -- import
  select * into r from public.crm_import(s, null, jsonb_build_array(
    jsonb_build_object('name', 'Dana M.', 'email', 'Dana@Example.com', 'phone', '330-555-0142', 'status', 'customer', 'tags', jsonb_build_array('wedding', 'baker'), 'notes', jsonb_build_array('Loves rye')),
    jsonb_build_object('name', 'Phone Match', 'phone', '216.555.0199', 'status', 'customer', 'follow_up_on', '2027-01-15'),
    jsonb_build_object('name', 'Brand New', 'email', 'brand@new.example', 'status', 'bogus', 'added_on', '2024-05-01', 'tags', jsonb_build_array('x', ''), 'notes', jsonb_build_array('Company: Acme')),
    jsonb_build_object('name', 'Brand New Again', 'email', 'BRAND@new.example', 'tags', jsonb_build_array('y')),
    jsonb_build_object('email', 'broken@', 'name', ''),
    jsonb_build_object('name', '', 'email', '', 'phone', '')
  ), 'fill', 'customers.csv');
  imp := r.import_id;
  out := out || case when r.added = 1 and r.updated = 3 and r.skipped = 2 then 'PASS' else 'FAIL' end || format(' import counts (added %s, updated %s, skipped %s)', r.added, r.updated, r.skipped) || chr(10);
  select * into r from public.contacts where id = c1;
  out := out || case when r.name = 'Dana Miller' and r.status = 'customer' and r.tags @> '{wedding,baker}' then 'PASS' else 'FAIL' end || ' import fills in without overwriting (name kept, status moved on, tags merged)' || chr(10);
  select * into r from public.contacts where id = c2;
  out := out || case when r.name = 'Phone Match' and r.status = 'contacted' and r.follow_up_on = '2027-01-15' then 'PASS' else 'FAIL' end || ' matched by phone digits; a status already set is kept' || chr(10);
  select * into r from public.contacts where site_id = s and email = 'brand@new.example';
  out := out || case when r.status = 'new' and r.created_at::date = '2024-05-01' and r.tags @> '{x,y}' and r.name = 'Brand New' then 'PASS' else 'FAIL' end || ' new person: unknown status → New, original date kept, duplicate rows merged' || chr(10);
  select count(*) into n from public.contacts where site_id = s and email is null and name is null and phone is null;
  out := out || case when n = 0 then 'PASS' else 'FAIL' end || ' empty rows aren''t saved' || chr(10);
  select count(*) into n from public.contacts where site_id = s and email like 'broken%';
  out := out || case when n = 0 then 'PASS' else 'FAIL' end || ' a broken email isn''t saved' || chr(10);
  select count(*) into n from public.contact_notes where import_id = imp;
  out := out || case when n = 2 then 'PASS' else 'FAIL' end || ' import notes saved with the importer as author' || chr(10);
  select * into r from public.crm_import(s, imp, jsonb_build_array(jsonb_build_object('name', 'Second Batch', 'email', 'second@batch.example')), 'skip');
  out := out || case when r.added = 1 then 'PASS' else 'FAIL' end || ' a second batch joins the same import' || chr(10);
  select * into r from public.crm_import(s, null, jsonb_build_array(jsonb_build_object('name', 'X', 'email', 'dana@example.com', 'tags', jsonb_build_array('zzz'))), 'skip');
  out := out || case when r.skipped = 1 and not exists (select 1 from public.contacts where id = c1 and 'zzz' = any(tags)) then 'PASS' else 'FAIL' end || ' "skip" mode leaves people already here alone' || chr(10);
  perform public.crm_import_done(imp);
  -- someone writes to a brand new person before the undo: they stay
  insert into public.contact_notes (site_id, contact_id, body) select s, id, 'called them' from public.contacts where site_id = s and email = 'second@batch.example';
  select * into r from public.crm_import_undo(imp);
  out := out || case when r.removed = 1 and r.restored = 2 and r.kept = 1 then 'PASS' else 'FAIL' end || format(' undo (removed %s, put back %s, kept %s)', r.removed, r.restored, r.kept) || chr(10);
  select * into r from public.contacts where id = c1;
  out := out || case when r.status = 'new' and r.tags = '{baker}' then 'PASS' else 'FAIL' end || ' undo puts people back how they were' || chr(10);
  select * into r from public.contacts where id = c2;
  out := out || case when r.name is null and r.follow_up_on is null then 'PASS' else 'FAIL' end || ' undo clears what the import filled in' || chr(10);
  select count(*) into n from public.contact_notes where import_id = imp; out := out || case when n = 0 then 'PASS' else 'FAIL' end || ' undo removes the import''s notes' || chr(10);
  begin perform public.crm_import_undo(imp); out := out || 'FAIL undo twice' || chr(10);
  exception when others then out := out || 'PASS can''t undo twice' || chr(10); end;

  -- delete on request
  select * into r from public.forget_person(s, c1);
  out := out || case when r.messages = 3 and r.notes = 3 and r.profile then 'PASS' else 'FAIL' end || format(' preview finds profile, %s messages (incl. spam and by phone), %s notes', r.messages, r.notes) || chr(10);
  select count(*) into n from public.contacts where id = c1; out := out || case when n = 1 then 'PASS' else 'FAIL' end || ' preview deletes nothing' || chr(10);
  select * into r from public.forget_person(s, c1, null, false);
  select count(*) into n from public.leads where site_id = s and (email ilike 'dana@example.com' or regexp_replace(coalesce(phone,''), '\D', '', 'g') like '%3305550142');
  out := out || case when n = 0 and not exists (select 1 from public.contacts where id = c1) and not exists (select 1 from public.contact_notes where contact_id = c1) then 'PASS' else 'FAIL' end || ' delete removes profile, notes and every message from them' || chr(10);
  select count(*) into n from public.leads where site_id = s and email = 'else@example.com'; out := out || case when n = 1 then 'PASS' else 'FAIL' end || ' other people''s messages stay' || chr(10);
  select summary into txt from public.activity_log where site_id = s and kind = 'delete';
  out := out || case when txt not ilike '%dana%' and txt like '%3 website messages%' then 'PASS' else 'FAIL' end || ' the record says what was deleted, not who: ' || txt || chr(10);
  -- a message with no profile
  select id into c3 from public.leads where site_id = s and email = 'else@example.com';
  select * into r from public.forget_person(s, null, c3, false);
  out := out || case when r.messages = 1 and not r.profile then 'PASS' else 'FAIL' end || ' delete works from a message with no profile' || chr(10);
  perform public.note_export(s, 'Downloaded 3 customers');
  select count(*) into n from public.activity_log where site_id = s; out := out || case when n >= 10 then 'PASS' else 'FAIL' end || ' owner sees the activity record (' || n || ')' || chr(10);
  insert into public.reminder_prefs (site_id, weekly) values (s, true);
  execute 'reset role';

  -- client with team management switched off
  update public.sites set team_on = false where id = s;
  perform set_config('request.jwt.claims', json_build_object('sub', o, 'role', 'authenticated')::text, true);
  execute 'set local role authenticated';
  begin perform public.team_invite(s, 'another@test.example', 'viewer'); out := out || 'FAIL invite while switched off' || chr(10);
  exception when insufficient_privilege then out := out || 'PASS with team switched off, owners can''t invite' || chr(10); end;
  execute 'reset role';

  -- the mail service's view
  select count(*) into n from public.mail_reminder_targets() where site_id = s;
  out := out || case when n = 1 then 'PASS' else 'FAIL' end || ' reminders go only to people who turned them on and still have access (' || n || ')' || chr(10);
  ok := public.mail_reminder_claim(o, s, 'weekly', '2026-12-07'); out := out || case when ok then 'PASS' else 'FAIL' end || ' first reminder of the day goes' || chr(10);
  ok := public.mail_reminder_claim(o, s, 'weekly', '2026-12-07'); out := out || case when not ok then 'PASS' else 'FAIL' end || ' a second one the same day doesn''t' || chr(10);
  ok := public.mail_thanks_claim(s, 'abc'); out := out || case when ok then 'PASS' else 'FAIL' end || ' first thank-you goes' || chr(10);
  ok := public.mail_thanks_claim(s, 'abc'); out := out || case when not ok then 'PASS' else 'FAIL' end || ' the same person doesn''t get two in a day' || chr(10);
  ok := public.mail_thanks_claim(s, 'def', 1); out := out || case when not ok then 'PASS' else 'FAIL' end || ' the daily cap per site holds' || chr(10);
  perform public.mail_reminder_off(o, s, 'weekly');
  select count(*) into n from public.mail_reminder_targets() where site_id = s; out := out || case when n = 0 then 'PASS' else 'FAIL' end || ' the turn-off link works' || chr(10);
  delete from public.site_members where site_id = s and user_id = l;
  raise exception '%', out;
end
$t$;
