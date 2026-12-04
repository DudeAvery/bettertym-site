-- Customer profiles in the portal: who wrote each note, safer note edits,
-- quick follow-up lookups, and a customer list with message counts.

-- Each note remembers its writer's email, filled in by the database so it can't be faked.
alter table public.contact_notes add column author_email text;

create or replace function private.note_author() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  new.author_email := (select u.email from auth.users u where u.id = new.author_id);
  return new;
end;
$$;
create trigger contact_notes_author before insert on public.contact_notes
for each row execute function private.note_author();

-- A note's words can be changed; which customer and site it belongs to can't.
revoke update on public.contact_notes from authenticated;
grant update (body) on public.contact_notes to authenticated;

-- Keep tag lists sensible.
alter table public.contacts add constraint contacts_tags_limit check (cardinality(tags) <= 20);

create index contacts_site_follow on public.contacts(site_id, follow_up_on) where follow_up_on is not null;
create index contacts_site_updated on public.contacts(site_id, updated_at desc);

-- The customer list. Runs as the signed-in person, so the usual rules decide what they see.
create or replace function public.crm_contacts(
  p_site uuid,
  p_search text default null,
  p_filter text default 'all',
  p_today date default current_date,
  p_limit int default 50,
  p_offset int default 0
) returns table (
  id uuid, name text, email text, phone text, status text, tags text[], follow_up_on date,
  created_at timestamptz, updated_at timestamptz, messages bigint, last_message_at timestamptz, total bigint
)
language sql stable security invoker set search_path = '' as $$
  with q as (
    select nullif(trim(coalesce(p_search, '')), '') as words,
           nullif(regexp_replace(coalesce(p_search, ''), '\D', '', 'g'), '') as digits
  ), found as (
    select c.*,
      (select count(*) from public.leads l where l.contact_id = c.id and not l.is_spam) as messages,
      (select max(l.created_at) from public.leads l where l.contact_id = c.id and not l.is_spam) as last_message_at
    from public.contacts c, q
    where c.site_id = p_site
      and (q.words is null
           or c.name ilike '%' || replace(replace(replace(q.words, '\', '\\'), '%', '\%'), '_', '\_') || '%'
           or c.email ilike '%' || replace(replace(replace(q.words, '\', '\\'), '%', '\%'), '_', '\_') || '%'
           or (q.digits is not null and length(q.digits) >= 3
               and regexp_replace(coalesce(c.phone, ''), '\D', '', 'g') like '%' || q.digits || '%'))
      and case coalesce(p_filter, 'all')
            when 'due' then c.follow_up_on is not null and c.follow_up_on <= p_today
            when 'new' then c.status = 'new'
            when 'contacted' then c.status = 'contacted'
            when 'customer' then c.status = 'customer'
            when 'not_a_fit' then c.status = 'not_a_fit'
            else true
          end
  )
  select f.id, f.name, f.email, f.phone, f.status, f.tags, f.follow_up_on, f.created_at, f.updated_at,
         f.messages, f.last_message_at, count(*) over () as total
  from found f
  order by case when p_filter = 'due' then f.follow_up_on end asc nulls last,
           greatest(f.updated_at, coalesce(f.last_message_at, f.updated_at)) desc
  limit least(greatest(coalesce(p_limit, 50), 1), 100) offset greatest(coalesce(p_offset, 0), 0);
$$;
revoke all on function public.crm_contacts(uuid, text, text, date, int, int) from public, anon;
grant execute on function public.crm_contacts(uuid, text, text, date, int, int) to authenticated;
