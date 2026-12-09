-- ShareShelf: email language + automatic owner payouts (Stripe Connect). Run once in Supabase SQL Editor. Safe to re-run.

-- 1. Email language: the app saves the language the person picked, the notify function writes in it.
alter table public.profiles add column if not exists lang text not null default 'en';
alter table public.profiles drop constraint if exists profiles_lang_check;
alter table public.profiles add constraint profiles_lang_check check (lang in ('en', 'et', 'ru'));

-- 2. Each owner's Stripe connected account (receives payouts).
-- Only the payments Edge Function (service role) writes here; a person can read only their own row.
create table if not exists public.payout_accounts (
  user_id uuid primary key references public.profiles(id) on delete cascade,
  stripe_account_id text not null unique,
  status text not null default 'pending' check (status in ('pending', 'active', 'restricted')),
  updated_at timestamptz not null default now()
);
alter table public.payout_accounts enable row level security;
drop policy if exists "payout account read own" on public.payout_accounts;
create policy "payout account read own" on public.payout_accounts for select to authenticated using (user_id = auth.uid());

-- 3. What was paid out to the owner for each finished rental.
--    sent    = transferred to the owner's Stripe account automatically
--    waiting = owner has not set up payouts yet; sent as soon as they do
create table if not exists public.payouts (
  booking_id uuid primary key references public.bookings(id) on delete cascade,
  owner_id uuid not null references public.profiles(id) on delete cascade,
  amount numeric(10,2) not null,
  status text not null default 'waiting' check (status in ('waiting', 'sent', 'failed')),
  transfer_id text,
  charge_id text,
  created_at timestamptz not null default now(),
  sent_at timestamptz
);
create index if not exists payouts_owner_idx on public.payouts (owner_id, status);
alter table public.payouts enable row level security;
drop policy if exists "payouts read owner" on public.payouts;
create policy "payouts read owner" on public.payouts for select to authenticated using (owner_id = auth.uid());
