-- Requests show "Responded" once Better Tym emails the client.
--
-- Microsoft 365 sends a hidden copy (Bcc) of every email Better Tym sends outside the company to the
-- portal's receiving address at Resend, which tells the `inbound` function. If the email came from a
-- @bettertym.com address and went to someone on a client's account (a team member, the site's lead
-- email address, or whoever asked), that client's waiting requests become "Responded". Only the sender
-- and recipient addresses are used; the email itself is never read or kept here.

alter table public.requests drop constraint if exists requests_status_check;
alter table public.requests add constraint requests_status_check
  check (status in ('open', 'responded', 'in_progress', 'done'));
alter table public.requests
  add column if not exists responded_at timestamptz,
  add column if not exists responded_by text;

create or replace function public.request_mark_responded(p_from text, p_recipients text[], p_sent_at timestamptz default null)
returns integer language plpgsql security definer set search_path = '' as $$
declare
  v_from text := lower(trim(coalesce(p_from, '')));
  v_at timestamptz := least(coalesce(p_sent_at, now()), now());
  v_rcpt text[];
  v_n integer;
begin
  -- Only Better Tym's own addresses count (not the portal's notify.bettertym.com emails).
  if v_from !~ '^[^@\s]+@bettertym\.com$' then return 0; end if;
  -- Better Tym writing to itself never answers a client.
  select array_agg(distinct lower(trim(x))) into v_rcpt
  from unnest(coalesce(p_recipients, '{}'::text[])) x
  where trim(x) like '%@%' and lower(trim(x)) !~ '@bettertym\.com$';
  if v_rcpt is null then return 0; end if;

  with hit as (
    select s.id as site_id from public.sites s where lower(s.notify_email) = any(v_rcpt)
    union
    select m.site_id from public.site_members m left join auth.users u on u.id = m.user_id
    where lower(coalesce(m.email, u.email)) = any(v_rcpt)
  ), marked as (
    update public.requests r
    set status = 'responded', responded_at = v_at, responded_by = v_from
    where r.status = 'open'
      and r.created_at <= v_at + interval '1 minute'
      and (r.site_id in (select site_id from hit)
           or exists (select 1 from auth.users a where a.id = r.user_id and lower(a.email) = any(v_rcpt)))
    returning r.id
  )
  select count(*) into v_n from marked;
  return v_n;
end $$;

revoke all on function public.request_mark_responded(text, text[], timestamptz) from public, anon, authenticated;
grant execute on function public.request_mark_responded(text, text[], timestamptz) to service_role;
