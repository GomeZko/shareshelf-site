-- ShareShelf: in-app chat per booking + names from Google sign-in.
-- Run once in Supabase: SQL Editor > New query > paste > Run. Safe to re-run.

-- ---------- Messages ----------
create table if not exists public.messages (
  id uuid primary key default gen_random_uuid(),
  booking_id uuid not null references public.bookings(id) on delete cascade,
  sender_id uuid not null references public.profiles(id) on delete cascade,
  body text check (char_length(body) <= 2000),
  photo_path text,
  created_at timestamptz not null default now(),
  check (coalesce(char_length(trim(body)), 0) > 0 or photo_path is not null)
);
create index if not exists messages_booking_idx on public.messages (booking_id, created_at);

-- When each person last opened a chat, for unread counts.
create table if not exists public.chat_reads (
  booking_id uuid not null references public.bookings(id) on delete cascade,
  user_id uuid not null references public.profiles(id) on delete cascade,
  last_read_at timestamptz not null default now(),
  primary key (booking_id, user_id)
);

alter table public.messages enable row level security;
alter table public.chat_reads enable row level security;

drop policy if exists "messages read parties" on public.messages;
drop policy if exists "messages send parties" on public.messages;
create policy "messages read parties" on public.messages for select to authenticated
  using (exists (select 1 from public.bookings b where b.id = booking_id and auth.uid() in (b.renter_id, b.owner_id)));
create policy "messages send parties" on public.messages for insert to authenticated
  with check (sender_id = auth.uid() and exists (
    select 1 from public.bookings b where b.id = booking_id and auth.uid() in (b.renter_id, b.owner_id)
      and b.status not in ('declined', 'cancelled')));
-- No update or delete policies: messages cannot be edited or removed, so they can serve as a record.

drop policy if exists "chat reads own" on public.chat_reads;
create policy "chat reads own" on public.chat_reads for all to authenticated
  using (user_id = auth.uid())
  with check (user_id = auth.uid() and exists (
    select 1 from public.bookings b where b.id = booking_id and auth.uid() in (b.renter_id, b.owner_id)));

-- Live updates for new messages (Realtime respects the read policy above).
do $$ begin
  if not exists (select 1 from pg_publication_tables where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'messages') then
    alter publication supabase_realtime add table public.messages;
  end if;
end $$;

-- Chat photos go to the private handover-photos bucket under <booking id>/chat/,
-- which the existing storage policies already limit to the two people in the booking.

-- ---------- Names for Google accounts ----------
create or replace function public.handle_new_user()
returns trigger language plpgsql security definer set search_path = public as $$
declare nm text;
begin
  nm := coalesce(
    nullif(new.raw_user_meta_data->>'display_name', ''),
    nullif(new.raw_user_meta_data->>'given_name', ''),
    nullif(split_part(coalesce(new.raw_user_meta_data->>'full_name', new.raw_user_meta_data->>'name', ''), ' ', 1), ''),
    'ShareShelf user');
  insert into public.profiles (id, display_name) values (new.id, left(nm, 60))
  on conflict (id) do nothing;
  return new;
end $$;
