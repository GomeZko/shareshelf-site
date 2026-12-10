-- ShareShelf: approximate place of an item, for "how far is it". Run once in Supabase SQL Editor. Safe to re-run.
-- The database keeps only the centre of a square of about 500 x 500 m, whatever the app sends,
-- so nobody can work out the owner's address. Distances are calculated on the renter's phone.

alter table public.items add column if not exists area_lat double precision;
alter table public.items add column if not exists area_lng double precision;
-- Both or neither, and only in and around Tallinn.
alter table public.items drop constraint if exists items_area_check;
alter table public.items add constraint items_area_check check (
  (area_lat is null and area_lng is null)
  or (area_lat is not null and area_lng is not null and area_lat between 59.2 and 59.7 and area_lng between 24.2 and 25.4));

-- Same squares as coarse() in app/geo.js.
create or replace function public.coarsen_item_area()
returns trigger language plpgsql set search_path = public as $$
begin
  new.area_lat := round(((floor(new.area_lat / 0.005) + 0.5) * 0.005)::numeric, 4);
  new.area_lng := round(((floor(new.area_lng / 0.01) + 0.5) * 0.01)::numeric, 4);
  return new;
end $$;
drop trigger if exists items_coarse_area on public.items;
create trigger items_coarse_area before insert or update on public.items
  for each row execute function public.coarsen_item_area();
