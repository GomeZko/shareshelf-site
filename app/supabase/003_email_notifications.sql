-- ShareShelf: email notifications. Run once in Supabase SQL Editor. Safe to re-run.

-- Each person can switch emails off in their profile.
alter table public.profiles add column if not exists email_notifications boolean not null default true;

-- What was sent, so the same event never sends twice and chat emails can be limited.
-- Only the notify Edge Function (service role) reads and writes this table.
create table if not exists public.notification_log (
  id uuid primary key default gen_random_uuid(),
  event_key text unique,
  booking_id uuid references public.bookings(id) on delete cascade,
  user_id uuid references public.profiles(id) on delete cascade,
  kind text not null,
  sent_at timestamptz not null default now()
);
create index if not exists notification_log_recent_idx on public.notification_log (booking_id, user_id, kind, sent_at desc);
alter table public.notification_log enable row level security;
-- No policies on purpose: app users cannot read or change the log.
