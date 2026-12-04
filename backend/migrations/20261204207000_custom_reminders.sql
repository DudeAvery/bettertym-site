-- Custom reminders:
--   each person picks when their reminder email comes, and which day the weekly summary arrives
--   a follow-up can have its own time; whoever set it gets a phone alert then (or an email if
--   they have no devices with alerts on)

alter table public.reminder_prefs
  add column send_hour smallint not null default 8 check (send_hour between 0 and 23),
  add column weekly_day smallint not null default 1 check (weekly_day between 0 and 6); -- 0 = Sunday

alter table public.contacts
  add column follow_up_at timestamptz,
  add column follow_up_user uuid references auth.users(id) on delete set null;
create index contacts_follow_up_at on public.contacts(follow_up_at) where follow_up_at is not null;
create index contacts_follow_up_user on public.contacts(follow_up_user);
grant update (follow_up_at) on public.contacts to authenticated;

-- The alert goes to whoever set the time; nobody can aim it at someone else.
-- Clearing the day clears the time.
create or replace function private.follow_up_owner() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if new.follow_up_on is null then new.follow_up_at := null; end if;
  if new.follow_up_at is null then
    new.follow_up_user := null;
  elsif tg_op = 'INSERT' or new.follow_up_at is distinct from old.follow_up_at then
    new.follow_up_user := coalesce(auth.uid(), new.follow_up_user);
  end if;
  return new;
end;
$$;
revoke all on function private.follow_up_owner() from public, anon, authenticated;
create trigger contacts_follow_up_owner before insert or update on public.contacts
for each row execute function private.follow_up_owner();

-- Each timed follow-up alerts once. Changing the time makes a new one.
create table private.follow_up_alerts (
  contact_id uuid not null references public.contacts(id) on delete cascade,
  follow_up_at timestamptz not null,
  sent_at timestamptz not null default now(),
  primary key (contact_id, follow_up_at)
);

-- For the mail function: timed follow-ups that are due now (within the last day), claimed so each goes once.
create or replace function public.mail_due_followups()
returns table (contact_id uuid, site_id uuid, site_name text, user_id uuid, user_email text,
               name text, email text, phone text, follow_up_at timestamptz, timezone text)
language sql security definer set search_path = '' as $$
  with cand as (
    select c.id, c.site_id, c.follow_up_user, c.name, c.email, c.phone, c.follow_up_at
    from public.contacts c
    where c.follow_up_at is not null and c.follow_up_at <= now() and c.follow_up_at > now() - interval '1 day'
      and c.follow_up_user is not null
      and not exists (select 1 from private.follow_up_alerts a where a.contact_id = c.id and a.follow_up_at = c.follow_up_at)
    limit 200
  ), claimed as (
    insert into private.follow_up_alerts (contact_id, follow_up_at)
    select id, follow_up_at from cand
    on conflict do nothing
    returning contact_id
  )
  select d.id, d.site_id, s.name, d.follow_up_user, u.email::text, d.name, d.email, d.phone, d.follow_up_at, s.timezone
  from cand d
  join claimed k on k.contact_id = d.id
  join public.sites s on s.id = d.site_id
  join auth.users u on u.id = d.follow_up_user
  where exists (select 1 from public.site_members m where m.site_id = d.site_id and m.user_id = d.follow_up_user)
     or exists (select 1 from public.staff st where st.user_id = d.follow_up_user);
$$;

-- Who has reminder emails on, now with their chosen hour and summary day.
drop function public.mail_reminder_targets();
create function public.mail_reminder_targets()
returns table (user_id uuid, email text, site_id uuid, site_name text, timezone text, follow_ups boolean, weekly boolean,
               send_hour smallint, weekly_day smallint)
language sql stable security definer set search_path = '' as $$
  select p.user_id, u.email::text, s.id, s.name, s.timezone, p.follow_ups, p.weekly, p.send_hour, p.weekly_day
  from public.reminder_prefs p
  join public.sites s on s.id = p.site_id and s.reminders_on
  join auth.users u on u.id = p.user_id
  where (p.follow_ups or p.weekly)
    and (exists (select 1 from public.site_members m where m.site_id = p.site_id and m.user_id = p.user_id)
         or exists (select 1 from public.staff st where st.user_id = p.user_id));
$$;

revoke all on function public.mail_due_followups(), public.mail_reminder_targets() from public, anon, authenticated;
grant execute on function public.mail_due_followups(), public.mail_reminder_targets() to service_role;
