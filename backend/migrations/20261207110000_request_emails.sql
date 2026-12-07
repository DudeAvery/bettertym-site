-- Better Tym gets an email for every new request from the portal ("Ask Better Tym").
--
-- A new request asks the mail function to send it right away (pg_net, after the insert commits).
-- The mail function claims it first, so each request is emailed once at most, and the
-- every-5-minutes reminders run picks up any that didn't go (a failed call or send).
-- Anyone can ask the mail function to email a request: it only ever emails Better Tym staff,
-- only about a request that exists and hasn't been emailed, so a guessed id does nothing.

alter table public.requests add column if not exists notified_at timestamptz;

-- Requests from before today were already seen in the portal; today's still get their email.
update public.requests set notified_at = created_at where notified_at is null and created_at < now() - interval '1 day';

-- Claim one request for its email. Returns nothing if it doesn't exist, was already emailed,
-- or is more than a day old (an email that late would only confuse).
create or replace function public.request_email_claim(p_id uuid)
returns table (id uuid, body text, created_at timestamptz, site_name text, site_slug text, asked_by text, facebook_page text, staff_emails text[])
language plpgsql security definer set search_path = '' as $$
begin
  return query
  with c as (
    update public.requests r set notified_at = now()
    where r.id = p_id and r.notified_at is null and r.created_at > now() - interval '1 day'
    returning r.id, r.body, r.created_at, r.site_id, r.user_id
  )
  select c.id, c.body, c.created_at, s.name, s.slug, u.email::text, f.page_name,
    array(select au.email::text from public.staff st join auth.users au on au.id = st.user_id
          where au.email is not null order by au.email)
  from c
  join public.sites s on s.id = c.site_id
  left join auth.users u on u.id = c.user_id
  left join public.site_facebook f on f.site_id = c.site_id;
end $$;

-- A send that failed: let the next reminders run try again.
create or replace function public.request_email_release(p_id uuid)
returns void language sql security definer set search_path = '' as $$
  update public.requests set notified_at = null where id = p_id;
$$;

-- Requests still waiting for their email (for the reminders run to pick up).
create or replace function public.request_email_waiting()
returns setof uuid language sql stable security definer set search_path = '' as $$
  select id from public.requests
  where notified_at is null and created_at > now() - interval '1 day' and created_at < now() - interval '1 minute'
  order by created_at limit 20;
$$;

revoke all on function public.request_email_claim(uuid) from public, anon, authenticated;
revoke all on function public.request_email_release(uuid) from public, anon, authenticated;
revoke all on function public.request_email_waiting() from public, anon, authenticated;
grant execute on function public.request_email_claim(uuid) to service_role;
grant execute on function public.request_email_release(uuid) to service_role;
grant execute on function public.request_email_waiting() to service_role;

-- Ask for the email as soon as a request is saved. Never blocks saving the request.
create or replace function private.request_email_now()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  begin
    perform net.http_post(
      url := 'https://zrwveutuuikapjspmpoq.supabase.co/functions/v1/mail',
      body := jsonb_build_object('action', 'request', 'id', new.id),
      headers := '{"Content-Type": "application/json"}'::jsonb,
      timeout_milliseconds := 30000
    );
  exception when others then
    null; -- the reminders run sends it within 5 minutes
  end;
  return new;
end $$;
revoke all on function private.request_email_now() from public, anon, authenticated;

drop trigger if exists requests_email on public.requests;
create trigger requests_email after insert on public.requests
  for each row execute function private.request_email_now();
