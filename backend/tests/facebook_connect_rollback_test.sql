-- Rollback test for Facebook connections. Paste into the Supabase SQL editor (or run with
-- execute_sql): it raises its results as an error, so nothing is kept, Vault secrets included.
do $t$
declare
  out text := '';
  s uuid := gen_random_uuid();
  o uuid := gen_random_uuid(); l uuid := gen_random_uuid(); v uuid := gen_random_uuid(); x uuid := gen_random_uuid();
  p1 uuid; p2 uuid; p3 uuid; old_secret uuid; new_secret uuid; n int; txt text; ok boolean;
begin
  insert into auth.users (id, email, aud, role) values
    (o, 'owner@test.example', 'authenticated', 'authenticated'), (l, 'leads@test.example', 'authenticated', 'authenticated'),
    (v, 'viewer@test.example', 'authenticated', 'authenticated'), (x, 'outsider@test.example', 'authenticated', 'authenticated');
  insert into public.sites (id, slug, name) values (s, 'zz-fb-test', 'FB Test Site');
  insert into public.site_members (site_id, user_id, role, email) values
    (s, o, 'owner', 'owner@test.example'), (s, l, 'leads', 'leads@test.example'), (s, v, 'viewer', 'viewer@test.example');

  -- ===== the connect function (service side) =====
  p1 := public.facebook_pending_create(s, o, '[{"id":"111","name":"Shop One","picture":"https://x/1.jpg","token":"tok-1"},{"id":"222","name":"Shop Two","picture":null,"token":"tok-2"}]'::jsonb);
  select count(*) into n from vault.secrets where id in (select (e ->> 'secret_id')::uuid from private.facebook_pending f, jsonb_array_elements(f.pages) e where f.id = p1);
  out := out || case when n = 2 then 'PASS' else 'FAIL' end || ' both Page tokens went into Vault' || chr(10);
  select count(*) into n from private.facebook_pending where id = p1 and pages::text like '%tok-%';
  out := out || case when n = 0 then 'PASS' else 'FAIL' end || ' no token is stored outside Vault' || chr(10);
  begin perform public.facebook_pending_create(s, l, '[{"id":"1","name":"x","token":"t"}]'::jsonb); out := out || 'FAIL a leads-only teammate can start a connection' || chr(10);
  exception when insufficient_privilege then out := out || 'PASS only owners can start a connection' || chr(10); end;
  ok := has_function_privilege('authenticated', 'public.facebook_token(text)', 'execute');
  out := out || case when not ok then 'PASS' else 'FAIL' end || ' signed-in people can''t read tokens' || chr(10);
  ok := has_function_privilege('authenticated', 'public.facebook_pending_create(uuid, uuid, jsonb)', 'execute');
  out := out || case when not ok then 'PASS' else 'FAIL' end || ' signed-in people can''t create pending sign-ins' || chr(10);

  -- ===== someone else can't use the sign-in =====
  perform set_config('request.jwt.claims', json_build_object('sub', x, 'role', 'authenticated')::text, true);
  execute 'set local role authenticated';
  select count(*) into n from public.facebook_pending_pages(p1);
  out := out || case when n = 0 then 'PASS' else 'FAIL' end || ' an outsider can''t see the Pages' || chr(10);
  begin perform public.facebook_choose(p1, '222'); out := out || 'FAIL an outsider can finish the connection' || chr(10);
  exception when others then out := out || 'PASS an outsider can''t finish the connection' || chr(10); end;
  execute 'reset role';

  -- ===== leads-only and view-only teammates =====
  perform set_config('request.jwt.claims', json_build_object('sub', l, 'role', 'authenticated')::text, true);
  execute 'set local role authenticated';
  out := out || case when not public.facebook_can_connect(s) then 'PASS' else 'FAIL' end || ' leads role isn''t offered Connect' || chr(10);
  begin perform public.facebook_disconnect(s); out := out || 'FAIL leads role can disconnect' || chr(10);
  exception when insufficient_privilege then out := out || 'PASS leads role can''t disconnect' || chr(10); end;
  execute 'reset role';

  -- ===== the owner picks a Page =====
  perform set_config('request.jwt.claims', json_build_object('sub', o, 'role', 'authenticated')::text, true);
  execute 'set local role authenticated';
  out := out || case when public.facebook_can_connect(s) then 'PASS' else 'FAIL' end || ' owner is offered Connect' || chr(10);
  select count(*) into n from public.facebook_pending_pages(p1);
  out := out || case when n = 2 then 'PASS' else 'FAIL' end || ' owner sees both Pages to pick from' || chr(10);
  begin perform public.facebook_choose(p1, '999'); out := out || 'FAIL a Page outside the sign-in can be picked' || chr(10);
  exception when others then out := out || 'PASS only Pages from the sign-in can be picked' || chr(10); end;
  txt := public.facebook_choose(p1, '222');
  out := out || case when txt = 'Shop Two' then 'PASS' else 'FAIL' end || ' owner connected Shop Two' || chr(10);
  execute 'reset role';
  select count(*) into n from private.facebook_pending where id = p1;
  out := out || case when n = 0 then 'PASS' else 'FAIL' end || ' the sign-in is cleared' || chr(10);
  select secret_id into old_secret from private.facebook_tokens where site_id = s;
  select count(*) into n from vault.secrets where description like 'Better Tym: Facebook Page token%' and id <> old_secret
    and created_at > now() - interval '1 minute';
  out := out || case when n = 0 then 'PASS' else 'FAIL' end || ' the Page not picked was removed from Vault' || chr(10);
  select token into txt from public.facebook_token('zz-fb-test');
  out := out || case when txt = 'tok-2' then 'PASS' else 'FAIL' end || ' the feed reads the picked Page''s token' || chr(10);
  select count(*) into n from public.activity_log where site_id = s and kind = 'facebook';
  out := out || case when n = 1 then 'PASS' else 'FAIL' end || ' the connection is in the activity record' || chr(10);

  -- ===== view-only sees the connection but can't change it =====
  perform set_config('request.jwt.claims', json_build_object('sub', v, 'role', 'authenticated')::text, true);
  execute 'set local role authenticated';
  select count(*) into n from public.site_facebook where site_id = s;
  out := out || case when n = 1 then 'PASS' else 'FAIL' end || ' teammates can see which Page is connected' || chr(10);
  begin update public.site_facebook set page_name = 'hacked' where site_id = s; get diagnostics n = row_count;
    out := out || case when n = 0 then 'PASS' else 'FAIL' end || ' teammates can''t change the connection' || chr(10);
  exception when insufficient_privilege then out := out || 'PASS teammates can''t change the connection' || chr(10); end;
  execute 'reset role';

  -- ===== connecting again replaces the old Page and its token =====
  p2 := public.facebook_pending_create(s, o, '[{"id":"333","name":"Shop Three","token":"tok-3"}]'::jsonb);
  perform set_config('request.jwt.claims', json_build_object('sub', o, 'role', 'authenticated')::text, true);
  execute 'set local role authenticated';
  perform public.facebook_choose(p2, '333');
  execute 'reset role';
  select count(*) into n from vault.secrets where id = old_secret;
  out := out || case when n = 0 then 'PASS' else 'FAIL' end || ' the old Page''s token was deleted' || chr(10);
  select token into txt from public.facebook_token('zz-fb-test');
  out := out || case when txt = 'tok-3' then 'PASS' else 'FAIL' end || ' the feed now reads the new Page' || chr(10);

  -- ===== old sign-ins expire and are swept =====
  p3 := public.facebook_pending_create(s, o, '[{"id":"444","name":"Old","token":"tok-4"}]'::jsonb);
  select (pages -> 0 ->> 'secret_id')::uuid into new_secret from private.facebook_pending where id = p3;
  update private.facebook_pending set created_at = now() - interval '31 minutes' where id = p3;
  perform set_config('request.jwt.claims', json_build_object('sub', o, 'role', 'authenticated')::text, true);
  execute 'set local role authenticated';
  select count(*) into n from public.facebook_pending_pages(p3);
  out := out || case when n = 0 then 'PASS' else 'FAIL' end || ' an expired sign-in can''t be used' || chr(10);
  execute 'reset role';
  perform private.facebook_sweep();
  select count(*) into n from vault.secrets where id = new_secret;
  out := out || case when n = 0 then 'PASS' else 'FAIL' end || ' an expired sign-in''s token is deleted' || chr(10);

  -- ===== disconnect =====
  select secret_id into old_secret from private.facebook_tokens where site_id = s;
  perform set_config('request.jwt.claims', json_build_object('sub', o, 'role', 'authenticated')::text, true);
  execute 'set local role authenticated';
  perform public.facebook_disconnect(s);
  execute 'reset role';
  select count(*) into n from public.site_facebook where site_id = s;
  out := out || case when n = 0 then 'PASS' else 'FAIL' end || ' disconnect removes the connection' || chr(10);
  select count(*) into n from vault.secrets where id = old_secret;
  out := out || case when n = 0 then 'PASS' else 'FAIL' end || ' disconnect deletes the token' || chr(10);
  select count(*) into n from public.facebook_token('zz-fb-test');
  out := out || case when n = 0 then 'PASS' else 'FAIL' end || ' the feed finds no token after disconnect' || chr(10);

  raise exception E'RESULTS\n%', out;
end;
$t$;
