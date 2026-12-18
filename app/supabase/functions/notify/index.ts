// ShareShelf "notify" Edge Function: sends email notifications through Resend.
// The app calls it right after an action, with the signed-in user's token.
// The function never trusts the request body: it reloads the booking or message
// from the database and checks that the caller really took part in it.
//
// Secrets (Supabase > Edge Functions > Secrets):
//   RESEND_API_KEY  required, from resend.com
//   MAIL_FROM       optional, default "ShareShelf <notify@shareshelf.ee>"
//   DEEPL_API_KEY   for automatic translation of listings, from deepl.com/pro-api
// SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY are provided by Supabase automatically.
import { createClient } from 'npm:@supabase/supabase-js@2.119.0';

const SUPABASE_URL = Deno.env.get('SUPABASE_URL')!;
const SERVICE_KEY = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? '';
const RESEND_API_KEY = Deno.env.get('RESEND_API_KEY');
const MAIL_FROM = Deno.env.get('MAIL_FROM') ?? 'ShareShelf <notify@shareshelf.ee>';
const APP_URL = 'https://shareshelf.ee/app/';
const CHAT_EMAIL_GAP_MIN = 30;   // at most one chat email per booking per person in this window
const ACTIVE_WINDOW_SEC = 90;    // skip chat email if the person had the chat open this recently

const cors = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
};
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...cors, 'Content-Type': 'application/json' } });
const esc = (s: unknown) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]!));

const admin = createClient(SUPABASE_URL, SERVICE_KEY, { auth: { persistSession: false } });

// ---------- email texts in the recipient's language (profiles.lang) ----------
type Lang = 'en' | 'et' | 'ru';
const LOCALE: Record<Lang, string> = { en: 'en-GB', et: 'et-EE', ru: 'ru-RU' };
const T: Record<Lang, Record<string, string>> = {
  en: {
    there: 'there', someone: 'Someone', user: 'ShareShelf user', photo: 'Sent a photo',
    msg_subject: 'New message from {who}', msg_heading: '{who} wrote to you', about: 'About: {title}', open_chat: 'Open the chat',
    req_subject: 'New booking request: {title}', req_heading: 'You have a new booking request', req_line: '{who} wants to rent {title}.',
    req_dates: 'Dates: {dates} · {total} · deposit {deposit}', req_msg: 'Message: “{msg}”', req_cta: 'Confirm or decline',
    conf_subject: 'Booking confirmed: {title}', conf_heading: 'Your booking is confirmed', conf_line: '{who} confirmed {title} for {dates}.',
    owner_note: 'Note from the owner: “{msg}”', conf_next: 'Agree on the handover in the chat. You pay on the pickup day.',
    decl_subject: 'Booking declined: {title}', decl_heading: 'Your booking was declined', decl_line: '{who} could not rent out {title} for {dates}.',
    decl_next: 'Try other dates or a similar item nearby.', decl_cta: 'Find another item',
    done_subject: 'Rental closed: {title}', done_heading: 'Thanks for returning the item', done_line: '{who} checked {title} and closed the rental.',
    done_next: 'How did it go? Your rating helps others trust each other.', done_cta: 'Rate the owner',
    footer: 'You get this email because you use ShareShelf. Turn emails off in the app under Profile.',
    want_subject: 'Someone listed what you were looking for: {title}', want_heading: 'Your request has an answer', want_line: '{who} listed {title} for you.',
    want_next: 'Open the item and send a booking request.', want_cta: 'See the item',
    exp_subject: 'Is your item still available?', exp_heading: 'Is it still available?', exp_line: 'These listings will soon be hidden from the catalogue, because nothing has changed in them for a while:',
    exp_next: 'Still renting them out? Open your profile and tap “Still available”. It takes one tap.', exp_item: '{title}: hidden after {date}', exp_cta: 'Open my items',
    req_verify: 'To confirm it, verify your identity with Stripe first. It takes about 5 minutes; the request waits 3 days.', req_verify_cta: 'Verify and confirm',
    vr_subject: 'Your request closes tomorrow: {title}', vr_heading: 'Someone is still waiting for you', vr_line: '{who} wants to rent {title}. Verify your identity with Stripe to confirm it; the request closes tomorrow.', vr_cta: 'Verify and confirm',
    ex_subject: 'Request closed: {title}', ex_heading: 'Your request was closed', ex_line: 'The owner of {title} did not verify their identity in time, so the request closed. Nothing was charged.', ex_cta: 'Find another item',
    rem_subject: 'Your listing was removed: {title}', rem_heading: 'Your listing was removed', rem_line: 'The ShareShelf team removed {title} from the catalogue.',
    rem_why: 'Reason: {why}', rem_note: 'Comment from the team: “{msg}”', rem_ask: 'Think this is a mistake? Just reply to this email.', rem_cta: 'See the rules',
    why_prohibited: 'prohibited item', why_fake: 'fake or misleading listing', why_photos: 'bad photos or description', why_duplicate: 'duplicate listing', why_unsafe: 'broken or unsafe item', why_wrong_price: 'wrong price or value', why_owner_request: 'you asked us to remove it', why_other: 'other reason',
  },
  et: {
    there: 'sõber', someone: 'Keegi', user: 'ShareShelfi kasutaja', photo: 'Saatis foto',
    msg_subject: 'Uus sõnum: {who}', msg_heading: '{who} kirjutas sulle', about: 'Teema: {title}', open_chat: 'Ava vestlus',
    req_subject: 'Uus broneeringusoov: {title}', req_heading: 'Sul on uus broneeringusoov', req_line: '{who} soovib rentida eset {title}.',
    req_dates: 'Kuupäevad: {dates} · {total} · tagatis {deposit}', req_msg: 'Sõnum: „{msg}“', req_cta: 'Kinnita või keeldu',
    conf_subject: 'Broneering kinnitatud: {title}', conf_heading: 'Sinu broneering on kinnitatud', conf_line: '{who} kinnitas eseme {title} kuupäevadeks {dates}.',
    owner_note: 'Omaniku märkus: „{msg}“', conf_next: 'Leppige üleandmine kokku vestluses. Maksad üleandmise päeval.',
    decl_subject: 'Broneeringust keelduti: {title}', decl_heading: 'Sinu broneeringust keelduti', decl_line: '{who} ei saa eset {title} kuupäevadeks {dates} välja rentida.',
    decl_next: 'Proovi teisi kuupäevi või sarnast eset lähedal.', decl_cta: 'Leia teine ese',
    done_subject: 'Rent lõpetatud: {title}', done_heading: 'Aitäh, et tagastasid eseme', done_line: '{who} kontrollis eset {title} ja lõpetas rendi.',
    done_next: 'Kuidas läks? Sinu hinnang aitab teistel üksteist usaldada.', done_cta: 'Hinda omanikku',
    footer: 'Saad selle kirja, sest kasutad ShareShelfi. E-kirjad saad välja lülitada rakenduses jaotises Profiil.',
    want_subject: 'Keegi lisas selle, mida otsisid: {title}', want_heading: 'Sinu soovile on vastus', want_line: '{who} lisas sinu jaoks eseme {title}.',
    want_next: 'Ava ese ja saada broneeringusoov.', want_cta: 'Vaata eset',
    exp_subject: 'Kas sinu ese on veel saadaval?', exp_heading: 'Kas see on veel saadaval?', exp_line: 'Need kuulutused peidetakse varsti kataloogist, sest neis pole mõnda aega midagi muutunud:',
    exp_next: 'Rendid neid veel välja? Ava profiil ja vajuta „Endiselt saadaval“.', exp_item: '{title}: peidetakse pärast {date}', exp_cta: 'Ava minu asjad',
    req_verify: 'Kinnitamiseks tuvasta esmalt oma isik Stripe’is. See võtab umbes 5 minutit; soov ootab 3 päeva.', req_verify_cta: 'Tuvasta ja kinnita',
    vr_subject: 'Sinu soov sulgub homme: {title}', vr_heading: 'Keegi ootab sind veel', vr_line: '{who} soovib rentida eset {title}. Tuvasta oma isik Stripe’is, et seda kinnitada; soov sulgub homme.', vr_cta: 'Tuvasta ja kinnita',
    ex_subject: 'Soov suletud: {title}', ex_heading: 'Sinu soov suleti', ex_line: 'Eseme {title} omanik ei tuvastanud oma isikut õigel ajal, seega soov suleti. Midagi ei võetud.', ex_cta: 'Leia teine ese',
    rem_subject: 'Sinu kuulutus eemaldati: {title}', rem_heading: 'Sinu kuulutus eemaldati', rem_line: 'ShareShelfi meeskond eemaldas kuulutuse {title} kataloogist.',
    rem_why: 'Põhjus: {why}', rem_note: 'Meeskonna kommentaar: „{msg}“', rem_ask: 'Kas see on eksitus? Vasta lihtsalt sellele kirjale.', rem_cta: 'Vaata reegleid',
    why_prohibited: 'keelatud ese', why_fake: 'võlts või eksitav kuulutus', why_photos: 'halvad fotod või kirjeldus', why_duplicate: 'korduv kuulutus', why_unsafe: 'katkine või ohtlik ese', why_wrong_price: 'vale hind või väärtus', why_owner_request: 'palusid selle eemaldada', why_other: 'muu põhjus',
  },
  ru: {
    there: 'друг', someone: 'Кто-то', user: 'Пользователь ShareShelf', photo: 'Отправил(а) фото',
    msg_subject: 'Новое сообщение от {who}', msg_heading: '{who} написал(а) вам', about: 'Вещь: {title}', open_chat: 'Открыть чат',
    req_subject: 'Новый запрос на аренду: {title}', req_heading: 'У вас новый запрос на аренду', req_line: '{who} хочет арендовать {title}.',
    req_dates: 'Даты: {dates} · {total} · залог {deposit}', req_msg: 'Сообщение: «{msg}»', req_cta: 'Подтвердить или отклонить',
    conf_subject: 'Бронь подтверждена: {title}', conf_heading: 'Ваша бронь подтверждена', conf_line: '{who} подтвердил(а) {title} на {dates}.',
    owner_note: 'Заметка владельца: «{msg}»', conf_next: 'Договоритесь о передаче в чате. Оплата — в день выдачи.',
    decl_subject: 'Бронь отклонена: {title}', decl_heading: 'Ваша бронь отклонена', decl_line: '{who} не может сдать {title} на {dates}.',
    decl_next: 'Попробуйте другие даты или похожую вещь рядом.', decl_cta: 'Найти другую вещь',
    done_subject: 'Аренда закрыта: {title}', done_heading: 'Спасибо, что вернули вещь', done_line: '{who} проверил(а) {title} и закрыл(а) аренду.',
    done_next: 'Как всё прошло? Ваша оценка помогает другим доверять друг другу.', done_cta: 'Оценить владельца',
    footer: 'Вы получили это письмо, потому что пользуетесь ShareShelf. Письма можно отключить в приложении в разделе «Профиль».',
    want_subject: 'Кто-то разместил то, что вы искали: {title}', want_heading: 'На ваш запрос ответили', want_line: '{who} разместил(а) для вас {title}.',
    want_next: 'Откройте вещь и отправьте запрос на аренду.', want_cta: 'Посмотреть вещь',
    exp_subject: 'Ваша вещь ещё доступна?', exp_heading: 'Вещь ещё доступна?', exp_line: 'Эти объявления скоро скроются из каталога, потому что в них давно ничего не менялось:',
    exp_next: 'Всё ещё сдаёте? Откройте профиль и нажмите «Ещё доступно».', exp_item: '{title}: скроется после {date}', exp_cta: 'Открыть мои вещи',
    req_verify: 'Чтобы подтвердить, сначала пройдите проверку личности в Stripe. Это около 5 минут; запрос ждёт 3 дня.', req_verify_cta: 'Пройти проверку',
    vr_subject: 'Запрос закроется завтра: {title}', vr_heading: 'Вас всё ещё ждут', vr_line: '{who} хочет арендовать {title}. Пройдите проверку личности в Stripe, чтобы подтвердить; завтра запрос закроется.', vr_cta: 'Пройти проверку',
    ex_subject: 'Запрос закрыт: {title}', ex_heading: 'Ваш запрос закрыт', ex_line: 'Владелец вещи {title} не прошёл проверку вовремя, поэтому запрос закрыт. Деньги не списывались.', ex_cta: 'Найти другую вещь',
    rem_subject: 'Ваше объявление удалено: {title}', rem_heading: 'Ваше объявление удалено', rem_line: 'Команда ShareShelf удалила {title} из каталога.',
    rem_why: 'Причина: {why}', rem_note: 'Комментарий команды: «{msg}»', rem_ask: 'Считаете, что это ошибка? Просто ответьте на это письмо.', rem_cta: 'Посмотреть правила',
    why_prohibited: 'запрещённая вещь', why_fake: 'фейковое или вводящее в заблуждение объявление', why_photos: 'плохие фото или описание', why_duplicate: 'повторное объявление', why_unsafe: 'сломанная или небезопасная вещь', why_wrong_price: 'неверная цена или стоимость', why_owner_request: 'вы попросили удалить', why_other: 'другая причина',
  },
};
// Fills {name} placeholders. Values go in as given: escape HTML before passing when needed.
const tr = (lang: Lang, key: string, vars: Record<string, string> = {}) =>
  (T[lang][key] ?? T.en[key]).replace(/\{(\w+)\}/g, (_, k) => vars[k] ?? '');
const money = (lang: Lang, n: unknown) => new Intl.NumberFormat(LOCALE[lang], { style: 'currency', currency: 'EUR' }).format(Number(n) || 0);
const day = (lang: Lang, iso: string) => new Intl.DateTimeFormat(LOCALE[lang], { day: 'numeric', month: 'short', timeZone: 'UTC' }).format(new Date(`${iso}T00:00:00Z`));

async function recipient(userId: string) {
  const [{ data: prof }, { data: u }] = await Promise.all([
    admin.from('profiles').select('display_name,email_notifications,lang,verified_at').eq('id', userId).single(),
    admin.auth.admin.getUserById(userId),
  ]);
  const lang: Lang = ['en', 'et', 'ru'].includes(prof?.lang) ? prof.lang : 'en';
  return { verified: !!prof?.verified_at, name: prof?.display_name ?? '', wants: prof?.email_notifications !== false, email: u?.user?.email ?? null, lang };
}

function layout(lang: Lang, heading: string, lines: string[], cta: string, link: string) {
  const footer = tr(lang, 'footer');
  const html = `<!doctype html><html lang="${lang}"><body style="margin:0;background:#F6F4EF;font-family:Arial,sans-serif;color:#1D1C1A">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0"><tr><td align="center" style="padding:24px 12px">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:520px;background:#ffffff;border-radius:16px">
<tr><td style="padding:20px 24px;background:#1F5C46;border-radius:16px 16px 0 0;color:#FFFFFF;font-size:20px;font-weight:bold">ShareShelf</td></tr>
<tr><td style="padding:24px">
<h1 style="margin:0 0 12px;font-size:22px">${esc(heading)}</h1>
${lines.map((l) => `<p style="margin:0 0 10px;font-size:15px;line-height:1.5">${l}</p>`).join('')}
<p style="margin:20px 0 4px"><a href="${link}" style="display:inline-block;background:#1F5C46;color:#ffffff;text-decoration:none;font-weight:bold;padding:12px 20px;border-radius:999px">${esc(cta)}</a></p>
</td></tr>
<tr><td style="padding:16px 24px;font-size:12px;color:#6B675F;border-top:1px solid #E3DFD6">${esc(footer)}<br>ShareShelf · Tallinn, Estonia · support@shareshelf.ee</td></tr>
</table></td></tr></table></body></html>`;
  const text = `${heading}\n\n${lines.map((l) => l.replace(/<[^>]+>/g, '')).join('\n')}\n\n${cta}: ${link}\n\n${footer}`;
  return { html, text };
}

async function send(to: string, subject: string, body: { html: string; text: string }) {
  if (!RESEND_API_KEY) return { skipped: 'RESEND_API_KEY is not set' };
  const r = await fetch('https://api.resend.com/emails', {
    method: 'POST',
    headers: { Authorization: `Bearer ${RESEND_API_KEY}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ from: MAIL_FROM, to: [to], subject, html: body.html, text: body.text, reply_to: 'support@shareshelf.ee' }),
  });
  if (!r.ok) throw new Error(`Resend ${r.status}: ${await r.text()}`);
  return { sent: true };
}

// Claim an event key first, so two calls for the same event cannot both send.
async function claim(event_key: string, booking_id: string, user_id: string, kind: string) {
  const { error } = await admin.from('notification_log').insert({ event_key, booking_id, user_id, kind });
  return !error; // unique violation = already sent
}

// Daily reminder, called by the database schedule (supabase/012_auto_hide.sql): one email per owner
// about listings that hide within 7 days. It takes no input and each listing is claimed once per
// 30-day period, so it is harmless if anyone else calls it.
async function remindExpiring() {
  const DAY = 86400000;
  const { data: items, error } = await admin.from('items').select('id,title,owner_id,renewed_at')
    .eq('is_active', true).eq('archived', false).lt('renewed_at', new Date(Date.now() - 23 * DAY).toISOString()).limit(500);
  if (error) throw error;
  const byOwner = new Map<string, typeof items>();
  for (const i of items) byOwner.set(i.owner_id, [...(byOwner.get(i.owner_id) ?? []), i]);
  let sent = 0;
  for (const [owner, list] of byOwner) {
    const to = await recipient(owner);
    if (!to.wants || !to.email) continue;
    const fresh: typeof items = [], keys: string[] = [];
    for (const i of list) {
      const event_key = `expiring:${i.id}:${i.renewed_at}`;
      const { error: dup } = await admin.from('notification_log').insert({ event_key, user_id: owner, kind: 'expiring' });
      if (!dup) { fresh.push(i); keys.push(event_key); }
    }
    if (!fresh.length) continue;
    const L = to.lang;
    const until = (iso: string) => day(L, new Date(new Date(iso).getTime() + 30 * DAY).toISOString().slice(0, 10));
    try {
      await send(to.email, tr(L, 'exp_subject'), layout(L, tr(L, 'exp_heading'), [tr(L, 'exp_line'),
        ...fresh.map((i) => '• ' + tr(L, 'exp_item', { title: `<b>${esc(i.title)}</b>`, date: until(i.renewed_at) })), tr(L, 'exp_next')], tr(L, 'exp_cta'), `${APP_URL}#/me`));
      sent++;
    } catch (err) { // try again tomorrow
      console.error(err);
      await admin.from('notification_log').delete().in('event_key', keys);
    }
  }
  return { sent };
}

// Hourly, called by the database schedule (supabase/015_verify_on_request.sql). Takes no input and claims
// every email once, so it is harmless if anyone else calls it.
//  * owners who have not verified, a day before their request closes: a reminder
//  * renters whose request closed because the owner did not verify: a note
async function requestEmails() {
  const HOUR = 3600000, now = Date.now();
  let sent = 0;
  const once = async (key: string, userId: string, kind: string, fn: () => Promise<unknown>) => {
    const { error: dup } = await admin.from('notification_log').insert({ event_key: key, user_id: userId, kind });
    if (dup) return;
    try { await fn(); sent++; } catch (err) { console.error(err); await admin.from('notification_log').delete().eq('event_key', key); }
  };
  const { data: waiting } = await admin.from('bookings').select('id,owner_id,renter_id,items(title)')
    .eq('status', 'requested').lt('created_at', new Date(now - 48 * HOUR).toISOString()).gt('created_at', new Date(now - 72 * HOUR).toISOString());
  for (const b of waiting ?? []) {
    const to = await recipient(b.owner_id);
    if (to.verified || !to.email) continue;
    const { data: r } = await admin.from('profiles').select('display_name').eq('id', b.renter_id).single();
    const L = to.lang, title = String((b.items as { title?: string } | null)?.title ?? '');
    await once(`verify-reminder:${b.id}`, b.owner_id, 'verify_reminder', () => send(to.email!, tr(L, 'vr_subject', { title }),
      layout(L, tr(L, 'vr_heading'), [tr(L, 'vr_line', { who: `<b>${esc(r?.display_name ?? tr(L, 'someone'))}</b>`, title: `<b>${esc(title)}</b>` })], tr(L, 'vr_cta'), `${APP_URL}#/rentals`)));
  }
  const { data: closed } = await admin.from('bookings').select('id,renter_id,items(title)')
    .eq('status', 'declined').eq('closed_reason', 'owner_not_verified').gt('created_at', new Date(now - 10 * 24 * HOUR).toISOString());
  for (const b of closed ?? []) {
    const to = await recipient(b.renter_id);
    if (!to.wants || !to.email) continue;
    const L = to.lang, title = String((b.items as { title?: string } | null)?.title ?? '');
    await once(`expired:${b.id}`, b.renter_id, 'request_expired', () => send(to.email!, tr(L, 'ex_subject', { title }),
      layout(L, tr(L, 'ex_heading'), [tr(L, 'ex_line', { title: `<b>${esc(title)}</b>` })], tr(L, 'ex_cta'), APP_URL)));
  }
  return { sent };
}

// ---------- automatic translation of listings (DeepL, secret DEEPL_API_KEY) ----------
// Called by the database after a listing is saved, and every 10 minutes as a safety net.
// It only takes listings that still need a translation, so calling it more often costs nothing.
const DEEPL_KEY = Deno.env.get('DEEPL_API_KEY') ?? '';
const DEEPL_URL = DEEPL_KEY.endsWith(':fx') ? 'https://api-free.deepl.com/v2/translate' : 'https://api.deepl.com/v2/translate';
const DEEPL_TARGET: Record<Lang, string> = { en: 'EN-GB', et: 'ET', ru: 'RU' };

async function deepl(text: string[], lang: Lang) {
  const res = await fetch(DEEPL_URL, {
    method: 'POST',
    headers: { Authorization: `DeepL-Auth-Key ${DEEPL_KEY}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ text, target_lang: DEEPL_TARGET[lang], preserve_formatting: true }),
  });
  if (!res.ok) throw new Error(`DeepL ${res.status}: ${(await res.text()).slice(0, 200)}`);
  const out = await res.json() as { translations: { detected_source_language: string; text: string }[] };
  return out.translations;
}

// Listings (title + description) and "looking for" requests (title + note) work the same way.
const TRANSLATE = [
  { claim: 'claim_translations', save: 'save_translation', body: 'description', param: 'p_description' },
  { claim: 'claim_wanted_translations', save: 'save_wanted_translation', body: 'note', param: 'p_note' },
];

async function translateItems() {
  if (!DEEPL_KEY) return { translated: 0, error: 'DEEPL_API_KEY is not set' };
  let translated = 0;
  for (const kind of TRANSLATE) {
    const { data: rows, error } = await admin.rpc(kind.claim, { p_limit: 10 });
    if (error) { console.error('translate', kind.claim, error); continue; }   // e.g. 017 not run yet
    for (const it of (rows ?? []) as Record<string, string | null>[]) {
      try {
        const title = it.title!, body = it[kind.body];
        const text = body ? [title, body] : [title];
        // English first: most texts are in Estonian or Russian, so this call is rarely wasted.
        const en = await deepl(text, 'en');
        // The longer text tells the language more reliably than a short title.
        const src = en[en.length - 1].detected_source_language.toLowerCase();
        const pack = (r: { text: string }[]) => ({ title: r[0].text, ...(body ? { [kind.body]: r[1].text } : {}) });
        const tr: Record<string, unknown> = {};
        if (src !== 'en') tr.en = pack(en);
        for (const l of ['et', 'ru'] as Lang[]) if (l !== src) tr[l] = pack(await deepl(text, l));
        const { data: saved } = await admin.rpc(kind.save,
          { p_id: it.id, p_title: title, [kind.param]: body, p_src: src, p_tr: tr });
        if (saved) translated++;
      } catch (e) {
        console.error('translate', it.id, e);
        if (String(e).includes('DeepL 456')) return { translated };   // monthly quota used up: try again later
      }
    }
  }
  return { translated };
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: cors });
  if (req.method !== 'POST') return json({ error: 'POST only' }, 405);
  try {
    const body = await req.json();
    if (body?.type === 'expiring') { await remindExpiring(); return json({ ok: true }); }
    if (body?.type === 'requests') return json(await requestEmails());
    if (body?.type === 'translate') return json(await translateItems());
    const token = (req.headers.get('Authorization') ?? '').replace(/^Bearer\s+/i, '');
    const { data: auth } = await admin.auth.getUser(token);
    const caller = auth?.user;
    if (!caller) return json({ error: 'Not signed in' }, 401);
    const { type, id } = body ?? {};
    if (!['booking', 'message', 'wanted', 'removed'].includes(type) || typeof id !== 'string') return json({ error: 'Bad request' }, 400);

    // The team removed a listing: tell the owner why. Sent even if the owner turned notifications off,
    // because it is a decision about their account, not a reminder.
    if (type === 'removed') {
      const { data: member } = await admin.from('team_members').select('user_id').eq('user_id', caller.id).maybeSingle();
      if (!member) return json({ error: 'Team only' }, 403);
      const { data: r } = await admin.from('item_removals').select('*').eq('id', id).maybeSingle();
      if (!r?.owner_id) return json({ error: 'Removal not found' }, 404);
      if (r.emailed_at) return json({ skipped: 'already sent' });
      const to = await recipient(r.owner_id);
      if (!to.email) return json({ skipped: 'owner has no email' });
      const L = to.lang;
      // Claim it first, so two clicks cannot send two emails; give the claim back if sending fails.
      const { data: claimed } = await admin.from('item_removals').update({ emailed_at: new Date().toISOString() }).eq('id', r.id).is('emailed_at', null).select('id');
      if (!claimed?.length) return json({ skipped: 'already sent' });
      try {
        // 'other' has no useful name of its own, the comment says it.
        const lines = [tr(L, 'rem_line', { title: `<b>${esc(r.title)}</b>` })];
        if (r.reason_code !== 'other') lines.push(tr(L, 'rem_why', { why: `<b>${esc(tr(L, `why_${r.reason_code}`))}</b>` }));
        if (r.reason) lines.push(r.reason_code === 'other' ? tr(L, 'rem_why', { why: `<b>${esc(r.reason)}</b>` }) : tr(L, 'rem_note', { msg: esc(r.reason) }));
        lines.push(tr(L, 'rem_ask'));
        const res = await send(to.email, tr(L, 'rem_subject', { title: String(r.title) }),
          layout(L, tr(L, 'rem_heading'), lines, tr(L, 'rem_cta'), 'https://shareshelf.ee/terms.html'));
        if (!('sent' in res)) await admin.from('item_removals').update({ emailed_at: null }).eq('id', r.id);
        return json(res);
      } catch (err) {
        await admin.from('item_removals').update({ emailed_at: null }).eq('id', r.id);
        throw err;
      }
    }

    if (type === 'wanted') {
      const { data: w } = await admin.from('wanted').select('*, items(id,title,owner_id)').eq('id', id).single();
      if (!w || w.status !== 'found' || !w.items || w.items.owner_id !== caller.id) return json({ error: 'Not your answer' }, 403);
      const to = await recipient(w.user_id);
      if (!to.wants || !to.email) return json({ skipped: 'recipient has emails off' });
      const { error: dup } = await admin.from('notification_log').insert({ event_key: `wanted:${w.id}`, user_id: w.user_id, kind: 'wanted' });
      if (dup) return json({ skipped: 'already sent' });
      const L = to.lang;
      const { data: from } = await admin.from('profiles').select('display_name').eq('id', caller.id).single();
      const who = `<b>${esc(from?.display_name ?? tr(L, 'someone'))}</b>`;
      return json(await send(to.email, tr(L, 'want_subject', { title: String(w.items.title) }),
        layout(L, tr(L, 'want_heading'), [tr(L, 'want_line', { who, title: `<b>${esc(w.items.title)}</b>` }), tr(L, 'want_next')], tr(L, 'want_cta'), `${APP_URL}#/item/${w.items.id}`)));
    }

    if (type === 'message') {
      const { data: m } = await admin.from('messages').select('*').eq('id', id).single();
      if (!m || m.sender_id !== caller.id) return json({ error: 'Not your message' }, 403);
      const { data: b } = await admin.from('bookings').select('*, items(title)').eq('id', m.booking_id).single();
      if (!b) return json({ error: 'Booking not found' }, 404);
      const toId = caller.id === b.owner_id ? b.renter_id : b.owner_id;
      const to = await recipient(toId);
      if (!to.wants || !to.email) return json({ skipped: 'recipient has emails off' });
      const { data: read } = await admin.from('chat_reads').select('last_read_at').eq('booking_id', b.id).eq('user_id', toId).maybeSingle();
      if (read && Date.now() - new Date(read.last_read_at).getTime() < ACTIVE_WINDOW_SEC * 1000) return json({ skipped: 'recipient is in the chat' });
      const since = new Date(Date.now() - CHAT_EMAIL_GAP_MIN * 60000).toISOString();
      const { count } = await admin.from('notification_log').select('id', { count: 'exact', head: true })
        .eq('booking_id', b.id).eq('user_id', toId).eq('kind', 'message').gte('sent_at', since);
      if (count) return json({ skipped: 'recent chat email already sent' });
      const { data: from } = await admin.from('profiles').select('display_name').eq('id', caller.id).single();
      await admin.from('notification_log').insert({ booking_id: b.id, user_id: toId, kind: 'message' });
      const L = to.lang;
      const name = from?.display_name ?? tr(L, 'user');
      const preview = m.body ? esc(m.body.length > 200 ? m.body.slice(0, 200) + '…' : m.body) : `<i>${esc(tr(L, 'photo'))}</i>`;
      return json(await send(to.email, tr(L, 'msg_subject', { who: name }),
        layout(L, tr(L, 'msg_heading', { who: name }), [tr(L, 'about', { title: `<b>${esc(b.items?.title)}</b>` }), `“${preview}”`], tr(L, 'open_chat'), `${APP_URL}#/chat/${b.id}`)));
    }

    // booking events: first decide who gets an email, then write it in their language
    const { data: b } = await admin.from('bookings').select('*, items(title)').eq('id', id).single();
    if (!b || ![b.owner_id, b.renter_id].includes(caller.id)) return json({ error: 'Not your booking' }, 403);
    let toId: string, kind: 'request' | 'confirmed' | 'declined' | 'completed';
    if (b.status === 'requested' && caller.id === b.renter_id) { toId = b.owner_id; kind = 'request'; }
    else if ((b.status === 'confirmed' || b.status === 'declined') && caller.id === b.owner_id) { toId = b.renter_id; kind = b.status; }
    else if (b.status === 'completed' && caller.id === b.owner_id) { toId = b.renter_id; kind = 'completed'; }
    else return json({ skipped: 'no email for this change' });

    const to = await recipient(toId);
    if (!to.wants || !to.email) return json({ skipped: 'recipient has emails off' });
    const L = to.lang;
    const { data: callerProfile } = await admin.from('profiles').select('display_name').eq('id', caller.id).single();
    const v = {
      who: `<b>${esc(callerProfile?.display_name ?? tr(L, 'someone'))}</b>`,
      title: `<b>${esc(b.items?.title)}</b>`,
      dates: `${day(L, b.start_date)} – ${day(L, b.end_date)}`,
    };
    const plainTitle = String(b.items?.title ?? '');
    let subject: string, mail: { html: string; text: string };
    if (kind === 'request') {
      subject = tr(L, 'req_subject', { title: plainTitle });
      mail = layout(L, tr(L, 'req_heading'), [
        tr(L, 'req_line', v),
        tr(L, 'req_dates', { dates: v.dates, total: money(L, b.total), deposit: money(L, b.deposit) }),
        b.renter_message ? tr(L, 'req_msg', { msg: esc(b.renter_message) }) : '',
        to.verified ? '' : `<b>${esc(tr(L, 'req_verify'))}</b>`,
      ].filter(Boolean), tr(L, to.verified ? 'req_cta' : 'req_verify_cta'), `${APP_URL}#/rentals`);
    } else if (kind === 'confirmed') {
      subject = tr(L, 'conf_subject', { title: plainTitle });
      mail = layout(L, tr(L, 'conf_heading'), [tr(L, 'conf_line', v), b.owner_note ? tr(L, 'owner_note', { msg: esc(b.owner_note) }) : tr(L, 'conf_next')], tr(L, 'open_chat'), `${APP_URL}#/chat/${b.id}`);
    } else if (kind === 'declined') {
      subject = tr(L, 'decl_subject', { title: plainTitle });
      mail = layout(L, tr(L, 'decl_heading'), [tr(L, 'decl_line', v), tr(L, 'decl_next')], tr(L, 'decl_cta'), APP_URL);
    } else {
      subject = tr(L, 'done_subject', { title: plainTitle });
      mail = layout(L, tr(L, 'done_heading'), [tr(L, 'done_line', v), tr(L, 'done_next')], tr(L, 'done_cta'), `${APP_URL}#/review/${b.id}`);
    }
    if (!(await claim(`${b.id}:${b.status}`, b.id, toId, b.status))) return json({ skipped: 'already sent' });
    return json(await send(to.email, subject, mail));
  } catch (err) {
    console.error(err);
    return json({ error: String((err as Error)?.message ?? err) }, 500);
  }
});
