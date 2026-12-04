-- Tune-up before client launch: an index for every foreign key, a primary key on the
-- sign-in log, and one rule per action so the staff rules no longer overlap the read rules.

create index if not exists contact_notes_author on public.contact_notes(author_id);
create index if not exists contact_notes_contact_site on public.contact_notes(contact_id, site_id);
drop index if exists public.contact_notes_contact;
create index if not exists invites_invited_by on public.invites(invited_by);
create index if not exists invites_site on public.invites(site_id);
create index if not exists leads_contact_site on public.leads(contact_id, site_id);
drop index if exists public.leads_contact;
create index if not exists publishes_user on public.publishes(user_id);
create index if not exists requests_user on public.requests(user_id);

alter table private.login_requests add column id bigint generated always as identity primary key;

-- Reading stays with "members see their sites" / "see memberships", which already include staff.
drop policy "staff manage sites" on public.sites;
create policy "staff add sites" on public.sites for insert to authenticated with check (private.is_staff());
create policy "staff change sites" on public.sites for update to authenticated using (private.is_staff()) with check (private.is_staff());
create policy "staff remove sites" on public.sites for delete to authenticated using (private.is_staff());

drop policy "staff manage memberships" on public.site_members;
create policy "staff add memberships" on public.site_members for insert to authenticated with check (private.is_staff());
create policy "staff change memberships" on public.site_members for update to authenticated using (private.is_staff()) with check (private.is_staff());
create policy "staff remove memberships" on public.site_members for delete to authenticated using (private.is_staff());
