-- A thank-you that didn't send doesn't count toward the one-per-day limit.
create or replace function public.mail_thanks_release(p_site uuid, p_email_hash text) returns void
language sql security definer set search_path = '' as $$
  delete from private.thanks_sent t
  where t.id = (select x.id from private.thanks_sent x where x.site_id = p_site and x.email_hash = p_email_hash order by x.sent_at desc limit 1);
$$;
revoke all on function public.mail_thanks_release(uuid, text) from public, anon, authenticated;
grant execute on function public.mail_thanks_release(uuid, text) to service_role;

-- The test at 10:41 AM Pacific on December 4 failed to send; let that person get one.
select public.mail_thanks_release(t.site_id, t.email_hash)
from private.thanks_sent t where t.email_hash like '287fb28d%' and t.sent_at between '2026-12-04 18:41:00+00' and '2026-12-04 18:42:00+00';
