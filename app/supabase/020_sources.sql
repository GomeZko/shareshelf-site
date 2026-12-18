-- ShareShelf: where sign-ups come from. Run once in Supabase SQL Editor. Safe to re-run.
--
-- Campaign links look like shareshelf.ee/?src=fb-groups (or /app/?src=...). The browser remembers the
-- first source it saw; a new account saves it once through set_source(). Accounts older than 7 days
-- are not tagged, so existing users who click a campaign link do not count as new.
-- pilot_sources() answers only accounts in public.team_members (see 009).

create table if not exists public.signup_sources (
  user_id    uuid primary key references public.profiles(id) on delete cascade,
  source     text not null check (source ~ '^[a-z0-9][a-z0-9-]{0,39}$'),
  created_at timestamptz not null default now()
);
alter table public.signup_sources enable row level security;
-- No policies: rows are written by set_source() and read by pilot_sources() only.

create or replace function public.set_source(p_src text)
returns boolean language plpgsql security definer set search_path = public as $$
declare src text := lower(trim(p_src));
begin
  if auth.uid() is null or src !~ '^[a-z0-9][a-z0-9-]{0,39}$' then return false; end if;
  if not exists (select 1 from auth.users where id = auth.uid() and created_at > now() - interval '7 days') then return false; end if;
  insert into public.signup_sources (user_id, source) values (auth.uid(), src) on conflict (user_id) do nothing;
  return found;
end $$;
revoke all on function public.set_source(text) from public;
grant execute on function public.set_source(text) to authenticated;

create or replace function public.pilot_sources()
returns json language plpgsql stable security definer set search_path = public as $$
declare r json;
begin
  if not exists (select 1 from public.team_members where user_id = auth.uid()) then
    raise exception 'TEAM_ONLY';
  end if;
  with people as (
    select p.id, coalesce(s.source, 'direct') as source
      from public.profiles p
      left join public.signup_sources s on s.user_id = p.id
     where not exists (select 1 from public.team_members t where t.user_id = p.id)
  ),
  per as (
    select pe.source,
           count(*) as signups,
           count(*) filter (where exists (select 1 from public.items i where i.owner_id = pe.id)) as listers,
           count(*) filter (where exists (select 1 from public.bookings b where b.renter_id = pe.id)) as requesters,
           coalesce(sum((select count(*) from public.bookings b where b.renter_id = pe.id and b.status = 'completed')), 0) as completed
      from people pe
     group by pe.source
  )
  select coalesce(json_agg(json_build_object('source', source, 'signups', signups, 'listers', listers,
                                             'requesters', requesters, 'completed', completed)
                           order by (source = 'direct'), signups desc, source), '[]'::json)
    into r from per;
  return r;
end $$;
revoke all on function public.pilot_sources() from public;
grant execute on function public.pilot_sources() to authenticated;
