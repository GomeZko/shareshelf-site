-- ShareShelf: remember which owners already have daily automatic payouts in Stripe.
-- The payments function sets the schedule once per active account (Balance Settings API).
-- Run once in Supabase SQL Editor. Safe to re-run.
alter table public.payout_accounts add column if not exists daily_payouts boolean not null default false;
