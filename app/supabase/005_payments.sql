-- ShareShelf: card payments with Stripe Checkout.
-- The renter pays rent + service fee and the deposit is held on the card (manual capture).
-- After the return check the rent, the fee and any damage charge are captured; the rest of the hold is released.
-- Payment columns are written only by the payments Edge Function (service role). Run once; safe to re-run.

alter table public.bookings
  add column if not exists service_fee numeric(8,2) not null default 0 check (service_fee >= 0),
  add column if not exists payment_status text not null default 'unpaid',
  add column if not exists checkout_session_id text,
  add column if not exists payment_intent_id text,
  add column if not exists paid_at timestamptz,
  add column if not exists captured_amount numeric(8,2),
  add column if not exists damage_charge numeric(8,2) not null default 0 check (damage_charge >= 0);

alter table public.bookings drop constraint if exists bookings_payment_status_check;
alter table public.bookings add constraint bookings_payment_status_check
  check (payment_status in ('unpaid','authorized','captured','released','failed'));

-- Pilot rule: a card hold lasts about 5 days, so paid rentals are up to 5 days
-- and payment opens on the pickup day.
create or replace function public.prepare_booking()
returns trigger language plpgsql security definer set search_path = public as $$
declare it public.items;
begin
  select * into it from public.items where id = new.item_id and is_active and not archived;
  if not found then raise exception 'Item is not available'; end if;
  new.owner_id := it.owner_id;
  new.days := (new.end_date - new.start_date) + 1;
  if new.days > 5 then raise exception 'During the pilot, rentals are up to 5 days.'; end if;
  new.total := it.price_per_day * new.days;
  new.service_fee := round(new.total * 0.125, 2);
  new.deposit := it.deposit;
  new.status := 'requested';
  new.owner_note := null;
  new.payment_status := 'unpaid';
  new.checkout_session_id := null;
  new.payment_intent_id := null;
  new.paid_at := null;
  new.captured_amount := null;
  new.damage_charge := 0;
  if new.start_date < (now() at time zone 'Europe/Tallinn')::date then raise exception 'Start date is in the past'; end if;
  return new;
end $$;

-- Users change status and notes only. Requests without a user (the Edge Function's
-- service role, the SQL editor) may update payment fields.
create or replace function public.check_booking_update()
returns trigger language plpgsql security definer set search_path = public as $$
declare me uuid := auth.uid();
begin
  if me is null then return new; end if;
  if new.item_id <> old.item_id or new.renter_id <> old.renter_id or new.owner_id <> old.owner_id
     or new.start_date <> old.start_date or new.end_date <> old.end_date
     or new.total <> old.total or new.deposit <> old.deposit or new.days <> old.days
     or new.service_fee <> old.service_fee or new.payment_status <> old.payment_status
     or new.checkout_session_id is distinct from old.checkout_session_id
     or new.payment_intent_id is distinct from old.payment_intent_id
     or new.paid_at is distinct from old.paid_at
     or new.captured_amount is distinct from old.captured_amount
     or new.damage_charge <> old.damage_charge then
    raise exception 'Booking details cannot be changed';
  end if;
  if new.status = old.status then
    if me = old.owner_id then return new; end if;            -- owner may edit the note
    raise exception 'Nothing to change';
  end if;
  if old.status = 'requested' and new.status in ('confirmed','declined') and me = old.owner_id then return new; end if;
  if old.status in ('requested','confirmed') and new.status = 'cancelled' and me = old.renter_id then return new; end if;
  if old.status = 'confirmed' and new.status = 'picked_up' and me in (old.owner_id, old.renter_id)
     and exists (select 1 from public.handovers h where h.booking_id = old.id and h.kind = 'pickup') then return new; end if;
  if old.status = 'picked_up' and new.status = 'completed' and me = old.owner_id
     and exists (select 1 from public.handovers h where h.booking_id = old.id and h.kind = 'return') then return new; end if;
  raise exception 'This status change is not allowed';
end $$;

-- Fee for bookings that are not paid yet.
update public.bookings set service_fee = round(total * 0.125, 2)
  where payment_status = 'unpaid' and service_fee = 0 and status in ('requested','confirmed');
