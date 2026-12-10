-- ShareShelf: the team can remove anyone's listing. Run once in Supabase SQL Editor. Safe to re-run.
-- Removing = archiving: the item leaves the catalogue for good (the owner cannot bring it back),
-- but past rentals, chats and ratings stay. Every removal is logged with who and why.

create table if not exists public.item_removals (
  id uuid primary key default gen_random_uuid(),
  item_id uuid references public.items(id) on delete set null,
  owner_id uuid references public.profiles(id) on delete cascade,
  title text not null,
  reason text not null check (char_length(reason) between 3 and 300),
  removed_by uuid references public.profiles(id) on delete set null,
  created_at timestamptz not null default now()
);
alter table public.item_removals enable row level security;
-- Owners may read why their item was removed (but not who did it). Nobody writes directly: only team_remove_item() does.
revoke all on public.item_removals from anon, authenticated;
grant select (item_id, owner_id, title, reason, created_at) on public.item_removals to authenticated;
drop policy if exists "removals read own" on public.item_removals;
create policy "removals read own" on public.item_removals for select to authenticated using (owner_id = auth.uid());

-- All listings that are not removed, for the team page.
create or replace function public.team_items()
returns json language plpgsql stable security definer set search_path = public as $$
begin
  if not exists (select 1 from public.team_members where user_id = auth.uid()) then raise exception 'TEAM_ONLY'; end if;
  return (select coalesce(json_agg(x order by x.created_at desc), '[]') from (
    select i.id, i.title, i.category, i.district, i.price_per_day, i.is_active, i.created_at,
           p.display_name as owner,
           (select count(*) from public.bookings b where b.item_id = i.id and b.status in ('requested', 'confirmed', 'picked_up')) as open_bookings
      from public.items i join public.profiles p on p.id = i.owner_id
     where not i.archived) x);
end $$;

create or replace function public.team_remove_item(p_item uuid, p_reason text)
returns void language plpgsql security definer set search_path = public as $$
declare it public.items;
begin
  if not exists (select 1 from public.team_members where user_id = auth.uid()) then raise exception 'TEAM_ONLY'; end if;
  if char_length(trim(coalesce(p_reason, ''))) not between 3 and 300 then raise exception 'REASON_REQUIRED'; end if;
  select * into it from public.items where id = p_item and not archived for update;
  if not found then raise exception 'ITEM_NOT_FOUND'; end if;
  -- items_guard (004) refuses this while the item has an open booking.
  update public.items set archived = true where id = p_item;
  insert into public.item_removals (item_id, owner_id, title, reason, removed_by)
    values (it.id, it.owner_id, it.title, trim(p_reason), auth.uid());
end $$;

revoke execute on function public.team_items() from public, anon;
revoke execute on function public.team_remove_item(uuid, text) from public, anon;
grant execute on function public.team_items() to authenticated;
grant execute on function public.team_remove_item(uuid, text) to authenticated;
