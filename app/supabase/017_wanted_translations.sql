-- ShareShelf: "Neighbours are looking for" requests are translated too, like listings (016).
-- Run once in Supabase SQL Editor, after 016. Safe to re-run.

alter table public.wanted add column if not exists src_lang text;
alter table public.wanted add column if not exists tr jsonb;
alter table public.wanted add column if not exists tr_claimed_at timestamptz;

-- Only the server writes translations; a new title or note drops the old translation.
create or replace function public.guard_wanted_translation()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if auth.uid() is null then return new; end if;   -- server (service role)
  if tg_op = 'INSERT' or new.title is distinct from old.title or new.note is distinct from old.note then
    new.tr := null; new.src_lang := null; new.tr_claimed_at := null;
  else
    new.tr := old.tr; new.src_lang := old.src_lang; new.tr_claimed_at := old.tr_claimed_at;
  end if;
  return new;
end $$;
drop trigger if exists wanted_translation_guard on public.wanted;
create trigger wanted_translation_guard before insert or update on public.wanted
  for each row execute function public.guard_wanted_translation();

-- Same call as for listings: the function translates whatever is waiting.
drop trigger if exists wanted_translate on public.wanted;
create trigger wanted_translate after insert or update of title, note on public.wanted
  for each row when (new.tr is null and new.status = 'open')
  execute function public.request_item_translation();

create or replace function public.claim_wanted_translations(p_limit int default 10)
returns table (id uuid, title text, note text)
language sql security definer set search_path = public as $$
  update public.wanted w set tr_claimed_at = now()
  where w.id in (
    select x.id from public.wanted x
    where x.tr is null and x.status = 'open'
      and (x.tr_claimed_at is null or x.tr_claimed_at < now() - interval '5 minutes')
    order by x.created_at desc
    limit least(greatest(p_limit, 1), 25)
    for update skip locked)
  returning w.id, w.title, w.note;
$$;

create or replace function public.save_wanted_translation(p_id uuid, p_title text, p_note text, p_src text, p_tr jsonb)
returns boolean language sql security definer set search_path = public as $$
  with u as (
    update public.wanted set tr = p_tr, src_lang = p_src, tr_claimed_at = null
    where id = p_id and title = p_title and note is not distinct from p_note
    returning 1)
  select exists (select 1 from u);
$$;

revoke all on function public.claim_wanted_translations(int) from public, anon, authenticated;
revoke all on function public.save_wanted_translation(uuid, text, text, text, jsonb) from public, anon, authenticated;
grant execute on function public.claim_wanted_translations(int) to service_role;
grant execute on function public.save_wanted_translation(uuid, text, text, text, jsonb) to service_role;

-- The 10-minute safety net now also looks at open requests (same job name, so it replaces 016's).
select cron.schedule('shareshelf-translate', '*/10 * * * *', $cron$
  select net.http_post(
    url := 'https://mzqzokrtxqprsjogskne.supabase.co/functions/v1/notify',
    headers := '{"Content-Type":"application/json","apikey":"sb_publishable_3oq2hwRmLhZX2CoQFb9X3g_lvChNOFp","Authorization":"Bearer sb_publishable_3oq2hwRmLhZX2CoQFb9X3g_lvChNOFp"}'::jsonb,
    body := '{"type":"translate"}'::jsonb)
  where exists (select 1 from public.items where tr is null and not archived)
     or exists (select 1 from public.wanted where tr is null and status = 'open');
$cron$);
