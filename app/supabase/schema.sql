-- ShareShelf MVP database schema
-- Run once in Supabase: SQL Editor > New query > paste > Run.
-- Safe to re-run: it drops and recreates the policies.

-- ---------- Tables ----------

create table if not exists public.profiles (
  id uuid primary key references auth.users(id) on delete cascade,
  display_name text not null default 'ShareShelf user' check (char_length(display_name) between 1 and 60),
  district text,
  created_at timestamptz not null default now()
);

create table if not exists public.items (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null references public.profiles(id) on delete cascade,
  title text not null check (char_length(title) between 2 and 80),
  category text not null check (category in ('Tools','Camping','Sports','Photo & video','Electronics','Party','Home','Other')),
  description text check (char_length(description) <= 1000),
  price_per_day numeric(8,2) not null check (price_per_day > 0 and price_per_day <= 200),
  deposit numeric(8,2) not null default 0 check (deposit >= 0 and deposit <= 500),
  item_value numeric(8,2) not null check (item_value > 0 and item_value <= 500),
  district text not null,
  photo_paths text[] not null default '{}',
  is_active boolean not null default true,
  created_at timestamptz not null default now()
);

create table if not exists public.bookings (
  id uuid primary key default gen_random_uuid(),
  item_id uuid not null references public.items(id) on delete cascade,
  renter_id uuid not null references public.profiles(id) on delete cascade,
  owner_id uuid not null references public.profiles(id) on delete cascade,
  start_date date not null,
  end_date date not null,
  days int not null check (days between 1 and 14),
  total numeric(8,2) not null check (total >= 0),
  deposit numeric(8,2) not null check (deposit >= 0),
  renter_message text check (char_length(renter_message) <= 500),
  owner_note text check (char_length(owner_note) <= 500),
  status text not null default 'requested'
    check (status in ('requested','confirmed','declined','cancelled','picked_up','completed')),
  created_at timestamptz not null default now(),
  check (end_date >= start_date),
  check (renter_id <> owner_id)
);

create table if not exists public.handovers (
  id uuid primary key default gen_random_uuid(),
  booking_id uuid not null references public.bookings(id) on delete cascade,
  kind text not null check (kind in ('pickup','return')),
  checklist jsonb not null default '{}',
  notes text check (char_length(notes) <= 500),
  photo_paths text[] not null default '{}',
  created_by uuid not null references public.profiles(id) on delete cascade,
  created_at timestamptz not null default now(),
  unique (booking_id, kind)
);

create table if not exists public.reviews (
  id uuid primary key default gen_random_uuid(),
  booking_id uuid not null references public.bookings(id) on delete cascade,
  reviewer_id uuid not null references public.profiles(id) on delete cascade,
  reviewee_id uuid not null references public.profiles(id) on delete cascade,
  rating int not null check (rating between 1 and 5),
  comment text check (char_length(comment) <= 500),
  created_at timestamptz not null default now(),
  unique (booking_id, reviewer_id)
);

create index if not exists items_active_idx on public.items (is_active, created_at desc);
create index if not exists bookings_renter_idx on public.bookings (renter_id);
create index if not exists bookings_owner_idx on public.bookings (owner_id);

-- ---------- Profile row for every new user ----------

create or replace function public.handle_new_user()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  insert into public.profiles (id, display_name)
  values (new.id, coalesce(nullif(new.raw_user_meta_data->>'display_name',''), 'ShareShelf user'))
  on conflict (id) do nothing;
  return new;
end $$;

drop trigger if exists on_auth_user_created on auth.users;
create trigger on_auth_user_created after insert on auth.users
  for each row execute function public.handle_new_user();

-- ---------- Booking rules enforced in the database ----------

-- On insert: owner, deposit and total are taken from the item, not from the client.
create or replace function public.prepare_booking()
returns trigger language plpgsql security definer set search_path = public as $$
declare it public.items;
begin
  select * into it from public.items where id = new.item_id and is_active;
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

drop trigger if exists bookings_prepare on public.bookings;
create trigger bookings_prepare before insert on public.bookings
  for each row execute function public.prepare_booking();

-- On update: only allowed status changes, by the right person.
create or replace function public.check_booking_update()
returns trigger language plpgsql security definer set search_path = public as $$
declare me uuid := auth.uid();
begin
  if new.item_id <> old.item_id or new.renter_id <> old.renter_id or new.owner_id <> old.owner_id
     or new.start_date <> old.start_date or new.end_date <> old.end_date
     or new.total <> old.total or new.deposit <> old.deposit or new.days <> old.days then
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

drop trigger if exists bookings_check_update on public.bookings;
create trigger bookings_check_update before update on public.bookings
  for each row execute function public.check_booking_update();

-- ---------- Row level security ----------

alter table public.profiles  enable row level security;
alter table public.items     enable row level security;
alter table public.bookings  enable row level security;
alter table public.handovers enable row level security;
alter table public.reviews   enable row level security;

drop policy if exists "profiles read" on public.profiles;
drop policy if exists "profiles update own" on public.profiles;
create policy "profiles read" on public.profiles for select to authenticated using (true);
create policy "profiles update own" on public.profiles for update to authenticated using (id = auth.uid()) with check (id = auth.uid());

drop policy if exists "items read" on public.items;
drop policy if exists "items insert own" on public.items;
drop policy if exists "items update own" on public.items;
drop policy if exists "items delete own" on public.items;
create policy "items read" on public.items for select to authenticated using (is_active or owner_id = auth.uid());
create policy "items insert own" on public.items for insert to authenticated with check (owner_id = auth.uid());
create policy "items update own" on public.items for update to authenticated using (owner_id = auth.uid()) with check (owner_id = auth.uid());
create policy "items delete own" on public.items for delete to authenticated using (owner_id = auth.uid());

drop policy if exists "bookings read parties" on public.bookings;
drop policy if exists "bookings insert renter" on public.bookings;
drop policy if exists "bookings update parties" on public.bookings;
create policy "bookings read parties" on public.bookings for select to authenticated
  using (renter_id = auth.uid() or owner_id = auth.uid());
create policy "bookings insert renter" on public.bookings for insert to authenticated
  with check (renter_id = auth.uid());
create policy "bookings update parties" on public.bookings for update to authenticated
  using (renter_id = auth.uid() or owner_id = auth.uid());

drop policy if exists "handovers read parties" on public.handovers;
drop policy if exists "handovers insert parties" on public.handovers;
create policy "handovers read parties" on public.handovers for select to authenticated
  using (exists (select 1 from public.bookings b where b.id = booking_id and auth.uid() in (b.renter_id, b.owner_id)));
create policy "handovers insert parties" on public.handovers for insert to authenticated
  with check (created_by = auth.uid() and exists (
    select 1 from public.bookings b where b.id = booking_id and (
      (kind = 'pickup' and b.status = 'confirmed' and auth.uid() in (b.renter_id, b.owner_id)) or
      (kind = 'return' and b.status = 'picked_up' and auth.uid() = b.owner_id))));

drop policy if exists "reviews read" on public.reviews;
drop policy if exists "reviews insert parties" on public.reviews;
create policy "reviews read" on public.reviews for select to authenticated using (true);
create policy "reviews insert parties" on public.reviews for insert to authenticated
  with check (reviewer_id = auth.uid() and exists (
    select 1 from public.bookings b where b.id = booking_id and b.status = 'completed'
      and ((auth.uid() = b.renter_id and reviewee_id = b.owner_id) or (auth.uid() = b.owner_id and reviewee_id = b.renter_id))));

-- ---------- Photo storage ----------
-- item-photos: listing photos, readable by signed-in users. Path: <user id>/<item id>/<file>
-- handover-photos: pickup and return evidence, readable only by the two parties. Path: <booking id>/<kind>/<file>

insert into storage.buckets (id, name, public) values ('item-photos', 'item-photos', false)
  on conflict (id) do nothing;
insert into storage.buckets (id, name, public) values ('handover-photos', 'handover-photos', false)
  on conflict (id) do nothing;

drop policy if exists "item photos read" on storage.objects;
drop policy if exists "item photos write own" on storage.objects;
drop policy if exists "item photos delete own" on storage.objects;
drop policy if exists "handover photos read parties" on storage.objects;
drop policy if exists "handover photos write parties" on storage.objects;

create policy "item photos read" on storage.objects for select to authenticated
  using (bucket_id = 'item-photos');
create policy "item photos write own" on storage.objects for insert to authenticated
  with check (bucket_id = 'item-photos' and (storage.foldername(name))[1] = auth.uid()::text);
create policy "item photos delete own" on storage.objects for delete to authenticated
  using (bucket_id = 'item-photos' and (storage.foldername(name))[1] = auth.uid()::text);

create policy "handover photos read parties" on storage.objects for select to authenticated
  using (bucket_id = 'handover-photos' and exists (
    select 1 from public.bookings b where b.id::text = (storage.foldername(name))[1]
      and auth.uid() in (b.renter_id, b.owner_id)));
create policy "handover photos write parties" on storage.objects for insert to authenticated
  with check (bucket_id = 'handover-photos' and exists (
    select 1 from public.bookings b where b.id::text = (storage.foldername(name))[1]
      and auth.uid() in (b.renter_id, b.owner_id)));
