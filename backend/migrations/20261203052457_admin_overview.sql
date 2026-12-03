create or replace function public.admin_overview() returns table (
  id uuid, name text, slug text, new_leads bigint, open_requests bigint, last_publish timestamptz, members bigint
)
language sql stable security definer set search_path = '' as $$
  select s.id, s.name, s.slug,
    (select count(*) from public.leads l where l.site_id = s.id and not l.handled and not l.is_spam),
    (select count(*) from public.requests r where r.site_id = s.id and r.status <> 'done'),
    (select max(p.created_at) from public.publishes p where p.site_id = s.id),
    (select count(*) from public.site_members m where m.site_id = s.id)
  from public.sites s
  where private.is_staff()
  order by s.name;
$$;
revoke all on function public.admin_overview() from public, anon;
grant execute on function public.admin_overview() to authenticated;
