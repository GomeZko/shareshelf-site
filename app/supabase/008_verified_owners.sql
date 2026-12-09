-- ShareShelf: only owners verified by Stripe can rent things out. Run once in Supabase SQL Editor. Safe to re-run.
-- "Verified" = the owner finished Stripe payout onboarding (ID document checked by Stripe) and their
-- connected account can receive transfers (payout_accounts.status = 'active').

-- 1. Public flag on the profile, so everyone can see the badge.
alter table public.profiles add column if not exists verified_at timestamptz;

-- People cannot set it themselves; only the payments function (via payout_accounts) does.
create or replace function public.guard_profile_verified()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if auth.uid() is not null then
    new.verified_at := old.verified_at;
  end if;
  return new;
end $$;
drop trigger if exists profiles_guard_verified on public.profiles;
create trigger profiles_guard_verified before update on public.profiles
  for each row execute function public.guard_profile_verified();

-- Keep the flag in step with the Stripe account status.
create or replace function public.sync_profile_verified()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  update public.profiles
     set verified_at = case when new.status = 'active' then coalesce(verified_at, now()) else null end
   where id = new.user_id;
  return new;
end $$;
drop trigger if exists payout_accounts_sync_verified on public.payout_accounts;
create trigger payout_accounts_sync_verified after insert or update of status on public.payout_accounts
  for each row execute function public.sync_profile_verified();

update public.profiles p set verified_at = coalesce(p.verified_at, pa.updated_at)
  from public.payout_accounts pa where pa.user_id = p.id and pa.status = 'active';

create or replace function public.is_verified(uid uuid)
returns boolean language sql stable security definer set search_path = public as $$
  select exists (select 1 from public.profiles where id = uid and verified_at is not null);
$$;

-- 2. New listings, and showing a hidden listing again, need a verified owner.
--    Existing listings of unverified owners stay visible, but cannot be booked (step 3).
create or replace function public.check_item_owner_verified()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if auth.uid() is not null
     and (tg_op = 'INSERT' or (new.is_active and not coalesce(old.is_active, false)))
     and not public.is_verified(new.owner_id) then
    raise exception 'OWNER_NOT_VERIFIED: Verify yourself with Stripe (Profile > Payouts) before you rent things out.';
  end if;
  return new;
end $$;
drop trigger if exists items_owner_verified on public.items;
create trigger items_owner_verified before insert or update of is_active on public.items
  for each row execute function public.check_item_owner_verified();

-- 3. No booking requests for items of unverified owners.
create or replace function public.check_booking_owner_verified()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if not public.is_verified((select owner_id from public.items where id = new.item_id)) then
    raise exception 'OWNER_NOT_VERIFIED_BOOKING: The owner has not verified their identity yet, so this item cannot be booked.';
  end if;
  return new;
end $$;
drop trigger if exists bookings_owner_verified on public.bookings;
create trigger bookings_owner_verified before insert on public.bookings
  for each row execute function public.check_booking_owner_verified();
