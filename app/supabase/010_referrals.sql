-- ShareShelf: invite links (shareshelf.ee/app/?ref=<code>). Run once in Supabase SQL Editor. Safe to re-run.
-- The code is the first 8 characters of the inviter's user id. A new account (under a day old)
-- records who invited it, once. Nobody can set or change it by hand.

alter table public.profiles add column if not exists referred_by uuid references public.profiles(id) on delete set null;

-- Extend the profile guard (008): users cannot change verified_at, nor referred_by except through set_referrer().
create or replace function public.guard_profile_verified()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if auth.uid() is not null then
    new.verified_at := old.verified_at;
    if coalesce(current_setting('ss.set_referrer', true), '') <> '1' then
      new.referred_by := old.referred_by;
    end if;
  end if;
  return new;
end $$;

create or replace function public.set_referrer(p_code text)
returns boolean language plpgsql security definer set search_path = public as $$
declare ref uuid; n int;
begin
  if auth.uid() is null or p_code !~ '^[0-9a-f]{8}$' then return false; end if;
  if (select created_at from auth.users where id = auth.uid()) < now() - interval '1 day' then return false; end if;
  select id into ref from public.profiles where left(id::text, 8) = p_code and id <> auth.uid() limit 1;
  if ref is null then return false; end if;
  perform set_config('ss.set_referrer', '1', true);
  update public.profiles set referred_by = ref where id = auth.uid() and referred_by is null;
  get diagnostics n = row_count;
  perform set_config('ss.set_referrer', '', true);
  return n > 0;
end $$;
grant execute on function public.set_referrer(text) to authenticated;

-- Dashboard: the same stats as 009, plus how many people joined through an invite link.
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
    'referred', (select count(*) from public.profiles where referred_by is not null),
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
