-- ShareShelf: listings hide themselves after 30 days without a sign of life from the owner.
-- Run once in Supabase SQL Editor, after 011. Safe to re-run.
-- Hidden, not deleted: the owner brings the item back with one tap ("Show again").
-- The 30 days restart when the owner edits, shows or extends the listing, or a booking moves forward.

-- Existing listings start their 30 days now, so nothing disappears on day one.
alter table public.items add column if not exists renewed_at timestamptz not null default now();
alter table public.items add column if not exists auto_hidden_at timestamptz;

-- Only the database sets these two columns, whatever the app sends.
create or replace function public.renew_item()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if tg_op = 'INSERT' then
    new.renewed_at := now(); new.auto_hidden_at := null;
  elsif auth.uid() = old.owner_id then
    new.renewed_at := now();
    new.auto_hidden_at := case when new.is_active then null else old.auto_hidden_at end;
  elsif auth.uid() is not null then
    new.renewed_at := old.renewed_at; new.auto_hidden_at := old.auto_hidden_at;
  end if;
  return new;
end $$;
drop trigger if exists items_renew on public.items;
create trigger items_renew before insert or update on public.items
  for each row execute function public.renew_item();

create or replace function public.renew_item_on_booking()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if new.status is distinct from old.status and new.status in ('confirmed', 'picked_up', 'completed') then
    update public.items set renewed_at = now() where id = new.item_id and not archived;
  end if;
  return new;
end $$;
drop trigger if exists bookings_renew_item on public.bookings;
create trigger bookings_renew_item after update of status on public.bookings
  for each row execute function public.renew_item_on_booking();

-- Items with a running rental or a request that can still be confirmed are left alone.
create or replace function public.hide_stale_items()
returns int language plpgsql security definer set search_path = public as $$
declare n int;
begin
  update public.items i set is_active = false, auto_hidden_at = now()
   where i.is_active and not i.archived and i.renewed_at < now() - interval '30 days'
     and not exists (select 1 from public.bookings b where b.item_id = i.id
           and (b.status in ('confirmed', 'picked_up') or (b.status = 'requested' and b.start_date >= current_date)));
  get diagnostics n = row_count;
  return n;
end $$;
revoke execute on function public.hide_stale_items() from public, anon, authenticated;

-- Every morning: hide stale items, then ask notify to email owners whose items hide within 7 days.
-- The key below is the public one from app/config.js.
create extension if not exists pg_cron;
create extension if not exists pg_net;
select cron.schedule('shareshelf-hide-stale', '0 6 * * *', 'select public.hide_stale_items()');
select cron.schedule('shareshelf-expiring-email', '10 6 * * *', $cron$
  select net.http_post(
    url := 'https://mzqzokrtxqprsjogskne.supabase.co/functions/v1/notify',
    headers := '{"Content-Type":"application/json","apikey":"sb_publishable_3oq2hwRmLhZX2CoQFb9X3g_lvChNOFp","Authorization":"Bearer sb_publishable_3oq2hwRmLhZX2CoQFb9X3g_lvChNOFp"}'::jsonb,
    body := '{"type":"expiring"}'::jsonb)
$cron$);
