-- ShareShelf: busy dates, "looking for" requests, pilot dashboard. Run once in Supabase SQL Editor. Safe to re-run.

-- ---------- 1. Busy dates ----------
-- Dates already taken by a confirmed or running rental. Anyone signed in may see the dates
-- (not who booked them), so the item page can show them.
create or replace function public.item_busy_dates(p_item uuid)
returns table (start_date date, end_date date)
language sql stable security definer set search_path = public as $$
  select b.start_date, b.end_date from public.bookings b
   where b.item_id = p_item and b.status in ('confirmed', 'picked_up')
     and b.end_date >= (now() at time zone 'Europe/Tallinn')::date
   order by b.start_date;
$$;
grant execute on function public.item_busy_dates(uuid) to authenticated;

-- No new request, and no confirmation, for dates that overlap a confirmed or running rental.
create or replace function public.check_booking_overlap()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if (tg_op = 'INSERT' or (new.status = 'confirmed' and old.status is distinct from 'confirmed'))
     and exists (select 1 from public.bookings b
                  where b.item_id = new.item_id and b.id <> new.id
                    and b.status in ('confirmed', 'picked_up')
                    and daterange(b.start_date, b.end_date, '[]') && daterange(new.start_date, new.end_date, '[]')) then
    raise exception 'DATES_TAKEN: These dates are already booked. Pick other dates.';
  end if;
  return new;
end $$;
drop trigger if exists bookings_no_overlap on public.bookings;
create trigger bookings_no_overlap before insert or update of status on public.bookings
  for each row execute function public.check_booking_overlap();

-- ---------- 2. "Looking for" requests ----------
create table if not exists public.wanted (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.profiles(id) on delete cascade default auth.uid(),
  title text not null check (char_length(title) between 2 and 80),
  category text,
  district text,
  needed_on date,
  note text check (char_length(note) <= 300),
  status text not null default 'open' check (status in ('open', 'found', 'closed')),
  item_id uuid references public.items(id) on delete set null,
  created_at timestamptz not null default now()
);
create index if not exists wanted_open_idx on public.wanted (status, created_at desc);
alter table public.wanted enable row level security;
drop policy if exists "wanted read" on public.wanted;
drop policy if exists "wanted insert own" on public.wanted;
drop policy if exists "wanted update own" on public.wanted;
drop policy if exists "wanted delete own" on public.wanted;
create policy "wanted read" on public.wanted for select to authenticated using (true);
create policy "wanted insert own" on public.wanted for insert to authenticated with check (user_id = auth.uid());
create policy "wanted update own" on public.wanted for update to authenticated using (user_id = auth.uid()) with check (user_id = auth.uid());
create policy "wanted delete own" on public.wanted for delete to authenticated using (user_id = auth.uid());

-- An owner who listed an item for a request links the two; the requester then gets an email.
create or replace function public.answer_wanted(p_wanted uuid, p_item uuid)
returns void language plpgsql security definer set search_path = public as $$
begin
  if not exists (select 1 from public.items where id = p_item and owner_id = auth.uid()) then
    raise exception 'Not your item';
  end if;
  update public.wanted set status = 'found', item_id = p_item where id = p_wanted and status = 'open' and user_id <> auth.uid();
end $$;
grant execute on function public.answer_wanted(uuid, uuid) to authenticated;

-- ---------- 3. Pilot dashboard (team only) ----------
create table if not exists public.team_members (user_id uuid primary key references public.profiles(id) on delete cascade);
alter table public.team_members enable row level security;
drop policy if exists "team read own" on public.team_members;
create policy "team read own" on public.team_members for select to authenticated using (user_id = auth.uid());
-- The first member: the account that set up Stripe payouts for the platform owner.
-- Add teammates later with: insert into public.team_members select id from auth.users where email = '...';
insert into public.team_members (user_id)
  select user_id from public.payout_accounts where status = 'active' order by updated_at limit 1
  on conflict do nothing;

create or replace function public.pilot_stats()
returns json language plpgsql stable security definer set search_path = public as $$
declare r json;
begin
  if not exists (select 1 from public.team_members where user_id = auth.uid()) then
    raise exception 'TEAM_ONLY';
  end if;
  select json_build_object(
    'users', (select count(*) from public.profiles),
    'users_7d', (select count(*) from auth.users where created_at > now() - interval '7 days'),
    'verified', (select count(*) from public.profiles where verified_at is not null),
    'items', (select count(*) from public.items where is_active and not archived),
    'owners', (select count(distinct owner_id) from public.items where is_active and not archived),
    'requests', (select count(*) from public.bookings),
    'confirmed', (select count(*) from public.bookings where status in ('confirmed', 'picked_up', 'completed')),
    'completed', (select count(*) from public.bookings where status = 'completed'),
    'declined', (select count(*) from public.bookings where status in ('declined', 'cancelled')),
    'paid_deals', (select count(*) from public.bookings where payment_status = 'captured'),
    'gmv', (select coalesce(sum(captured_amount), 0) from public.bookings where payment_status = 'captured'),
    'fees', (select coalesce(sum(service_fee), 0) from public.bookings where payment_status = 'captured'),
    'held', (select coalesce(sum(total + service_fee + deposit), 0) from public.bookings where payment_status = 'authorized'),
    'payouts_sent', (select coalesce(sum(amount), 0) from public.payouts where status = 'sent'),
    'payouts_waiting', (select coalesce(sum(amount), 0) from public.payouts where status <> 'sent'),
    'wanted_open', (select count(*) from public.wanted where status = 'open'),
    'wanted_found', (select count(*) from public.wanted where status = 'found'),
    'reviews', (select count(*) from public.reviews),
    'avg_rating', (select round(avg(rating)::numeric, 1) from public.reviews),
    'categories', (select coalesce(json_agg(c), '[]') from (select category, count(*) as n from public.items where is_active and not archived group by category order by n desc) c),
    'wanted_top', (select coalesce(json_agg(w), '[]') from (select title, district, created_at from public.wanted where status = 'open' order by created_at desc limit 8) w),
    'signups', (select coalesce(json_agg(d), '[]') from (
        select to_char(day, 'YYYY-MM-DD') as day, (select count(*) from auth.users u where u.created_at::date = day) as n
          from generate_series((now() - interval '13 days')::date, now()::date, interval '1 day') day) d)
  ) into r;
  return r;
end $$;
grant execute on function public.pilot_stats() to authenticated;
