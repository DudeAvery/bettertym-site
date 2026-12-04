-- Emails the portal sends on a client's behalf:
--   thank-you emails  an automatic "we got your message" to whoever fills in the form,
--                     from the address each client chooses (their domain must be set up in Resend)
--   reminders         opt-in only: each person turns on follow-up reminders and a weekly summary
--                     for themselves; nobody gets one by default

alter table public.sites
  add column timezone text not null default 'America/New_York' check (char_length(timezone) <= 60),
  add column reminders_on boolean not null default true,
  add column thanks_on boolean not null default false,
  add column thanks_from_name text check (char_length(thanks_from_name) <= 100),
  add column thanks_from_email text check (thanks_from_email ~ '^[^\s@<>"]+@[^\s@<>"]+\.[^\s@<>"]+$' and char_length(thanks_from_email) <= 320),
  add column thanks_reply_to text check (thanks_reply_to ~ '^[^\s@<>"]+@[^\s@<>"]+\.[^\s@<>"]+$' and char_length(thanks_reply_to) <= 320),
  add column thanks_subject text check (char_length(thanks_subject) <= 150),
  add column thanks_body text check (char_length(thanks_body) <= 3000);

-- Each person's own reminder choices, per site. Off unless they turn them on.
create table public.reminder_prefs (
  user_id uuid not null default auth.uid() references auth.users(id) on delete cascade,
  site_id uuid not null references public.sites(id) on delete cascade,
  follow_ups boolean not null default false,
  weekly boolean not null default false,
  updated_at timestamptz not null default now(),
  primary key (user_id, site_id)
);
create index reminder_prefs_site on public.reminder_prefs(site_id);
alter table public.reminder_prefs enable row level security;
revoke all on public.reminder_prefs from anon;
create policy "see own reminders" on public.reminder_prefs for select to authenticated
  using (user_id = (select auth.uid()));
create policy "set own reminders" on public.reminder_prefs for insert to authenticated
  with check (user_id = (select auth.uid()) and private.can_view(site_id));
create policy "change own reminders" on public.reminder_prefs for update to authenticated
  using (user_id = (select auth.uid())) with check (user_id = (select auth.uid()) and private.can_view(site_id));
create policy "clear own reminders" on public.reminder_prefs for delete to authenticated
  using (user_id = (select auth.uid()));
create trigger reminder_prefs_touch before update on public.reminder_prefs
for each row execute function private.touch_updated_at();

-- Removing someone from a site also stops their reminders for it.
create or replace function private.drop_reminders() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  delete from public.reminder_prefs p where p.user_id = old.user_id and p.site_id = old.site_id
    and not exists (select 1 from public.staff s where s.user_id = old.user_id);
  return old;
end;
$$;
create trigger site_members_drop_reminders after delete on public.site_members
for each row execute function private.drop_reminders();

-- Each reminder goes out once a day at most, however often the job runs.
create table private.mail_log (
  user_id uuid not null,
  site_id uuid not null,
  kind text not null,
  day date not null,
  sent_at timestamptz not null default now(),
  primary key (user_id, site_id, kind, day)
);

-- Thank-you emails: one per person per day per site, and a daily cap per site, so a
-- public form can't be used to flood someone's inbox. Only a hash of the address is kept.
create table private.thanks_sent (
  id bigint generated always as identity primary key,
  site_id uuid not null references public.sites(id) on delete cascade,
  email_hash text not null,
  sent_at timestamptz not null default now()
);
create index thanks_sent_lookup on private.thanks_sent(site_id, email_hash, sent_at);
create index thanks_sent_site_time on private.thanks_sent(site_id, sent_at);

create or replace function public.mail_thanks_claim(p_site uuid, p_email_hash text, p_daily_cap int default 100) returns boolean
language plpgsql security definer set search_path = '' as $$
begin
  delete from private.thanks_sent where sent_at < now() - interval '2 days';
  if exists (select 1 from private.thanks_sent t where t.site_id = p_site and t.email_hash = p_email_hash and t.sent_at > now() - interval '1 day') then
    return false;
  end if;
  if (select count(*) from private.thanks_sent t where t.site_id = p_site and t.sent_at > now() - interval '1 day') >= p_daily_cap then
    return false;
  end if;
  insert into private.thanks_sent (site_id, email_hash) values (p_site, p_email_hash);
  return true;
end;
$$;

create or replace function public.mail_reminder_claim(p_user uuid, p_site uuid, p_kind text, p_day date) returns boolean
language plpgsql security definer set search_path = '' as $$
begin
  delete from private.mail_log where day < current_date - 30;
  insert into private.mail_log (user_id, site_id, kind, day) values (p_user, p_site, p_kind, p_day) on conflict do nothing;
  return found;
end;
$$;

-- Who has reminders on, for sites that offer them, and still has access.
create or replace function public.mail_reminder_targets()
returns table (user_id uuid, email text, site_id uuid, site_name text, timezone text, follow_ups boolean, weekly boolean)
language sql stable security definer set search_path = '' as $$
  select p.user_id, u.email::text, s.id, s.name, s.timezone, p.follow_ups, p.weekly
  from public.reminder_prefs p
  join public.sites s on s.id = p.site_id and s.reminders_on
  join auth.users u on u.id = p.user_id
  where (p.follow_ups or p.weekly)
    and (exists (select 1 from public.site_members m where m.site_id = p.site_id and m.user_id = p.user_id)
         or exists (select 1 from public.staff st where st.user_id = p.user_id));
$$;

-- The one-click "turn these off" link in each reminder.
create or replace function public.mail_reminder_off(p_user uuid, p_site uuid, p_kind text) returns void
language sql security definer set search_path = '' as $$
  update public.reminder_prefs p
  set follow_ups = case when p_kind in ('follow_ups', 'all') then false else p.follow_ups end,
      weekly = case when p_kind in ('weekly', 'all') then false else p.weekly end
  where p.user_id = p_user and p.site_id = p_site;
$$;

revoke all on function public.mail_thanks_claim(uuid, text, int), public.mail_reminder_claim(uuid, uuid, text, date),
  public.mail_reminder_targets(), public.mail_reminder_off(uuid, uuid, text) from public, anon, authenticated;
grant execute on function public.mail_thanks_claim(uuid, text, int), public.mail_reminder_claim(uuid, uuid, text, date),
  public.mail_reminder_targets(), public.mail_reminder_off(uuid, uuid, text) to service_role;
revoke all on function private.drop_reminders() from public, anon, authenticated;
