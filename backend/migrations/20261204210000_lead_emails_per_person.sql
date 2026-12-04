-- Each person can choose to get an email for every new lead, on top of the site's main
-- "Lead emails go to" address. Off unless they turn it on.
alter table public.reminder_prefs add column new_leads boolean not null default false;

-- For the form service: everyone on a site who turned lead emails on and still has access.
create or replace function public.lead_email_recipients(p_site uuid) returns table (email text)
language sql stable security definer set search_path = '' as $$
  select distinct lower(u.email::text)
  from public.reminder_prefs p
  join auth.users u on u.id = p.user_id
  where p.site_id = p_site and p.new_leads and u.email is not null
    and (exists (select 1 from public.site_members m where m.site_id = p_site and m.user_id = p.user_id)
         or exists (select 1 from public.staff st where st.user_id = p.user_id));
$$;
revoke all on function public.lead_email_recipients(uuid) from public, anon, authenticated;
grant execute on function public.lead_email_recipients(uuid) to service_role;
