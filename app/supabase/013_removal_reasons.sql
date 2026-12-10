-- ShareShelf: removal reasons from a list, a removal log for the team, and an email to the owner.
-- Run once in Supabase SQL Editor, after 011. Safe to re-run.

alter table public.item_removals add column if not exists reason_code text not null default 'other';
alter table public.item_removals add column if not exists emailed_at timestamptz;  -- set by the notify function
alter table public.item_removals drop constraint if exists item_removals_code_check;
alter table public.item_removals add constraint item_removals_code_check
  check (reason_code in ('prohibited', 'fake', 'photos', 'duplicate', 'unsafe', 'wrong_price', 'owner_request', 'other'));
-- "reason" is now the team's optional comment; it is required only for 'other'.
alter table public.item_removals alter column reason drop not null;
alter table public.item_removals drop constraint if exists item_removals_other_check;
alter table public.item_removals add constraint item_removals_other_check check (reason_code <> 'other' or reason is not null);
grant select (reason_code) on public.item_removals to authenticated;

-- Returns the id of the log entry, so the app can ask notify to email the owner.
create or replace function public.team_remove_item(p_item uuid, p_code text, p_note text)
returns uuid language plpgsql security definer set search_path = public as $$
declare
  it public.items;
  note text := nullif(trim(coalesce(p_note, '')), '');
  rid uuid;
begin
  if not exists (select 1 from public.team_members where user_id = auth.uid()) then raise exception 'TEAM_ONLY'; end if;
  if p_code is null or char_length(coalesce(note, 'none')) not between 3 and 300 or (p_code = 'other' and note is null) then
    raise exception 'REASON_REQUIRED';
  end if;
  select * into it from public.items where id = p_item and not archived for update;
  if not found then raise exception 'ITEM_NOT_FOUND'; end if;
  -- items_guard (004) refuses this while the item has an open booking.
  update public.items set archived = true where id = p_item;
  insert into public.item_removals (item_id, owner_id, title, reason_code, reason, removed_by)
    values (it.id, it.owner_id, it.title, p_code, note, auth.uid()) returning id into rid;
  return rid;
end $$;

-- The last 100 removals, for the team page.
create or replace function public.team_removals()
returns json language plpgsql stable security definer set search_path = public as $$
begin
  if not exists (select 1 from public.team_members where user_id = auth.uid()) then raise exception 'TEAM_ONLY'; end if;
  return (select coalesce(json_agg(x order by x.created_at desc), '[]') from (
    select r.id, r.title, r.reason_code, r.reason, r.created_at, r.emailed_at, o.display_name as owner, t.display_name as removed_by
      from public.item_removals r
      left join public.profiles o on o.id = r.owner_id
      left join public.profiles t on t.id = r.removed_by
     order by r.created_at desc limit 100) x);
end $$;

revoke execute on function public.team_remove_item(uuid, text, text) from public, anon;
revoke execute on function public.team_removals() from public, anon;
grant execute on function public.team_remove_item(uuid, text, text) to authenticated;
grant execute on function public.team_removals() to authenticated;
