-- ShareShelf: owners verify with Stripe when someone wants their item, not before listing.
-- Run once in Supabase SQL Editor. Safe to re-run.
--   * Anyone can list up to 3 items without verification.
--   * Renters can send requests to unverified owners.
--   * Confirming a request (and so payment, pickup and payout) still needs a verified owner.
--   * A request to an owner who has not verified within 3 days closes by itself.

-- 1. Listing: unverified owners may have up to 3 visible items.
create or replace function public.check_item_owner_verified()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if auth.uid() is not null
     and (tg_op = 'INSERT' or (new.is_active and not coalesce(old.is_active, false)))
     and new.is_active and not public.is_verified(new.owner_id)
     and (select count(*) from public.items
           where owner_id = new.owner_id and is_active and not archived and id <> new.id) >= 3 then
    raise exception 'OWNER_UNVERIFIED_LIMIT: Verify yourself with Stripe to list more than 3 items.';
  end if;
  return new;
end $$;

-- 2. Requests to unverified owners are allowed now.
drop trigger if exists bookings_owner_verified on public.bookings;

-- 3. Confirming needs a verified owner. Only the database closes requests for that reason.
alter table public.bookings add column if not exists closed_reason text;
alter table public.bookings drop constraint if exists bookings_closed_reason_check;
alter table public.bookings add constraint bookings_closed_reason_check check (closed_reason is null or closed_reason = 'owner_not_verified');
create or replace function public.guard_booking_verification()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if auth.uid() is not null then
    new.closed_reason := old.closed_reason;
    if old.status = 'requested' and new.status = 'confirmed' and not public.is_verified(old.owner_id) then
      raise exception 'OWNER_NOT_VERIFIED_CONFIRM: Verify yourself with Stripe to confirm this request.';
    end if;
  end if;
  return new;
end $$;
drop trigger if exists bookings_guard_verification on public.bookings;
create trigger bookings_guard_verification before update on public.bookings
  for each row execute function public.guard_booking_verification();

-- 4. Close requests whose owner did not verify within 3 days (the renter gets an email from notify).
create or replace function public.expire_unverified_requests()
returns int language plpgsql security definer set search_path = public as $$
declare n int;
begin
  update public.bookings b set status = 'declined', closed_reason = 'owner_not_verified'
   where b.status = 'requested' and b.created_at < now() - interval '3 days'
     and not public.is_verified(b.owner_id);
  get diagnostics n = row_count;
  return n;
end $$;
revoke execute on function public.expire_unverified_requests() from public, anon, authenticated;

-- Every hour: close expired requests, then let notify send the emails (closed requests, and a
-- reminder to owners whose request closes within a day).
select cron.schedule('shareshelf-unverified-requests', '20 * * * *', $cron$
  select public.expire_unverified_requests();
  select net.http_post(
    url := 'https://mzqzokrtxqprsjogskne.supabase.co/functions/v1/notify',
    headers := '{"Content-Type":"application/json","apikey":"sb_publishable_3oq2hwRmLhZX2CoQFb9X3g_lvChNOFp","Authorization":"Bearer sb_publishable_3oq2hwRmLhZX2CoQFb9X3g_lvChNOFp"}'::jsonb,
    body := '{"type":"requests"}'::jsonb);
$cron$);
