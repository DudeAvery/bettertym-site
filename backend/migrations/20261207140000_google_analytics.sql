-- Clients connect their own Google Analytics in the portal (Account → Google Analytics).
-- The site's owner (or Better Tym) saves the GA4 Measurement ID here. bettertym.com/stats.js,
-- already on every client site, gets it back from the `stats` function with the page view, asks
-- the visitor first, and loads Google Analytics only after they say OK. No rebuild needed.

alter table public.sites add column if not exists google_analytics text
  check (google_analytics is null or google_analytics ~ '^G-[A-Z0-9]{4,20}$');

-- Set or clear (empty) the site's Measurement ID. Owners and Better Tym only.
create or replace function public.site_google_analytics(p_site uuid, p_id text)
returns text language plpgsql security definer set search_path = '' as $$
declare
  v text := nullif(upper(trim(coalesce(p_id, ''))), '');
begin
  if not private.is_owner(p_site) then
    raise exception 'Only the site''s owner can change this.' using errcode = '42501';
  end if;
  if v is not null and v !~ '^G-[A-Z0-9]{4,20}$' then
    raise exception 'That doesn''t look like a Measurement ID. It starts with G-, like G-AB12CD34EF.' using errcode = '22023';
  end if;
  update public.sites set google_analytics = v where id = p_site;
  return v;
end $$;
revoke all on function public.site_google_analytics(uuid, text) from public, anon;
grant execute on function public.site_google_analytics(uuid, text) to authenticated, service_role;
