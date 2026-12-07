-- ShareShelf: owners can edit, hide and delete their listings without losing rental history.
-- Run once in Supabase SQL Editor. Safe to re-run.

-- A removed item that has rental history is archived instead of deleted.
alter table public.items add column if not exists archived boolean not null default false;

-- Catalogue shows active, non-archived items. Owners always see their own items,
-- and both people in a booking can still see the item it was about.
drop policy if exists "items read" on public.items;
create policy "items read" on public.items for select to authenticated using (
  (is_active and not archived)
  or owner_id = auth.uid()
  or exists (select 1 from public.bookings b where b.item_id = items.id and auth.uid() in (b.renter_id, b.owner_id)));

-- Rules checked in the database, whatever the app sends.
create or replace function public.guard_item_changes()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if tg_op = 'DELETE' then
    if exists (select 1 from public.bookings where item_id = old.id and status in ('requested','confirmed','picked_up')) then
      raise exception 'ITEM_HAS_ACTIVE_BOOKINGS: Finish or decline the active bookings for this item first.';
    end if;
    if exists (select 1 from public.bookings where item_id = old.id) then
      raise exception 'ITEM_HAS_BOOKINGS: This item has rentals in its history, so it is removed from the catalogue instead.';
    end if;
    return old;
  end if;
  if new.archived and not old.archived and exists (
       select 1 from public.bookings where item_id = old.id and status in ('requested','confirmed','picked_up')) then
    raise exception 'ITEM_HAS_ACTIVE_BOOKINGS: Finish or decline the active bookings for this item first.';
  end if;
  if old.archived and not new.archived then
    raise exception 'A removed item cannot be put back. List it again instead.';
  end if;
  if new.archived then new.is_active := false; end if;
  return new;
end $$;

drop trigger if exists items_guard on public.items;
create trigger items_guard before update or delete on public.items
  for each row execute function public.guard_item_changes();

-- New bookings only for items that are in the catalogue.
create or replace function public.prepare_booking()
returns trigger language plpgsql security definer set search_path = public as $$
declare it public.items;
begin
  select * into it from public.items where id = new.item_id and is_active and not archived;
  if not found then raise exception 'Item is not available'; end if;
  new.owner_id := it.owner_id;
  new.days := (new.end_date - new.start_date) + 1;
  new.total := it.price_per_day * new.days;
  new.deposit := it.deposit;
  new.status := 'requested';
  new.owner_note := null;
  if new.start_date < current_date then raise exception 'Start date is in the past'; end if;
  return new;
end $$;
