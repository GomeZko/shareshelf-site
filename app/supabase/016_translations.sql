-- ShareShelf: listings are translated automatically into English, Estonian and Russian.
-- Run once in Supabase SQL Editor, after 015. Safe to re-run.
-- The "notify" Edge Function does the work through DeepL (secret DEEPL_API_KEY).
-- People always see the original too: the app shows "Translated automatically · Show original".

-- src_lang: language the owner wrote in ('et', 'ru', 'en', or another DeepL code).
-- tr: {"ru": {"title": "…", "description": "…"}, "en": {…}} for the other languages. Null = still to translate.
alter table public.items add column if not exists src_lang text;
alter table public.items add column if not exists tr jsonb;
alter table public.items add column if not exists tr_claimed_at timestamptz;

-- Only the server writes translations. When the owner changes the title or description,
-- the old translation is dropped and a new one is made.
create or replace function public.guard_item_translation()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if auth.uid() is null then return new; end if;   -- server (service role)
  if tg_op = 'INSERT' or new.title is distinct from old.title or new.description is distinct from old.description then
    new.tr := null; new.src_lang := null; new.tr_claimed_at := null;
  else
    new.tr := old.tr; new.src_lang := old.src_lang; new.tr_claimed_at := old.tr_claimed_at;
  end if;
  return new;
end $$;
drop trigger if exists items_translation_guard on public.items;
create trigger items_translation_guard before insert or update on public.items
  for each row execute function public.guard_item_translation();

-- New or changed text: ask the function to translate right away (it runs after the save is committed).
create or replace function public.request_item_translation()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  perform net.http_post(
    url := 'https://mzqzokrtxqprsjogskne.supabase.co/functions/v1/notify',
    headers := '{"Content-Type":"application/json","apikey":"sb_publishable_3oq2hwRmLhZX2CoQFb9X3g_lvChNOFp","Authorization":"Bearer sb_publishable_3oq2hwRmLhZX2CoQFb9X3g_lvChNOFp"}'::jsonb,
    body := '{"type":"translate"}'::jsonb);
  return null;
exception when others then
  return null;   -- a failed call never blocks saving; the schedule below picks it up
end $$;
drop trigger if exists items_translate on public.items;
create trigger items_translate after insert or update of title, description on public.items
  for each row when (new.tr is null and not new.archived)
  execute function public.request_item_translation();

-- The function takes a few items at a time. Two runs never take the same item,
-- and an item left half-done is taken again after 5 minutes.
create or replace function public.claim_translations(p_limit int default 10)
returns table (id uuid, title text, description text)
language sql security definer set search_path = public as $$
  update public.items i set tr_claimed_at = now()
  where i.id in (
    select x.id from public.items x
    where x.tr is null and not x.archived
      and (x.tr_claimed_at is null or x.tr_claimed_at < now() - interval '5 minutes')
    order by x.created_at desc
    limit least(greatest(p_limit, 1), 25)
    for update skip locked)
  returning i.id, i.title, i.description;
$$;

-- Saved only if the text is still the one that was translated.
create or replace function public.save_translation(p_id uuid, p_title text, p_description text, p_src text, p_tr jsonb)
returns boolean language sql security definer set search_path = public as $$
  with u as (
    update public.items set tr = p_tr, src_lang = p_src, tr_claimed_at = null
    where id = p_id and title = p_title and description is not distinct from p_description
    returning 1)
  select exists (select 1 from u);
$$;

revoke all on function public.claim_translations(int) from public, anon, authenticated;
revoke all on function public.save_translation(uuid, text, text, text, jsonb) from public, anon, authenticated;
grant execute on function public.claim_translations(int) to service_role;
grant execute on function public.save_translation(uuid, text, text, text, jsonb) to service_role;

-- Safety net: every 10 minutes, if anything is still untranslated (DeepL was down, or the
-- listings existed before this feature), ask again. Existing listings get translated this way.
select cron.schedule('shareshelf-translate', '*/10 * * * *', $cron$
  select net.http_post(
    url := 'https://mzqzokrtxqprsjogskne.supabase.co/functions/v1/notify',
    headers := '{"Content-Type":"application/json","apikey":"sb_publishable_3oq2hwRmLhZX2CoQFb9X3g_lvChNOFp","Authorization":"Bearer sb_publishable_3oq2hwRmLhZX2CoQFb9X3g_lvChNOFp"}'::jsonb,
    body := '{"type":"translate"}'::jsonb)
  where exists (select 1 from public.items where tr is null and not archived);
$cron$);
