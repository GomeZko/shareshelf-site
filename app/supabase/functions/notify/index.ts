// ShareShelf "notify" Edge Function: sends email notifications through Resend.
// The app calls it right after an action, with the signed-in user's token.
// The function never trusts the request body: it reloads the booking or message
// from the database and checks that the caller really took part in it.
//
// Secrets (Supabase > Edge Functions > Secrets):
//   RESEND_API_KEY  required, from resend.com
//   MAIL_FROM       optional, default "ShareShelf <notify@shareshelf.ee>"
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

async function recipient(userId: string) {
  const [{ data: prof }, { data: u }] = await Promise.all([
    admin.from('profiles').select('display_name,email_notifications').eq('id', userId).single(),
    admin.auth.admin.getUserById(userId),
  ]);
  return { name: prof?.display_name ?? 'there', wants: prof?.email_notifications !== false, email: u?.user?.email ?? null };
}

function layout(heading: string, lines: string[], cta: string, link: string) {
  const html = `<!doctype html><html><body style="margin:0;background:#F1EDFF;font-family:Arial,sans-serif;color:#160F33">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0"><tr><td align="center" style="padding:24px 12px">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:520px;background:#ffffff;border-radius:16px">
<tr><td style="padding:20px 24px;background:#5B2EFF;border-radius:16px 16px 0 0;color:#FFD23F;font-size:20px;font-weight:bold">ShareShelf</td></tr>
<tr><td style="padding:24px">
<h1 style="margin:0 0 12px;font-size:22px">${esc(heading)}</h1>
${lines.map((l) => `<p style="margin:0 0 10px;font-size:15px;line-height:1.5">${l}</p>`).join('')}
<p style="margin:20px 0 4px"><a href="${link}" style="display:inline-block;background:#5B2EFF;color:#ffffff;text-decoration:none;font-weight:bold;padding:12px 20px;border-radius:999px">${esc(cta)}</a></p>
</td></tr>
<tr><td style="padding:16px 24px;font-size:12px;color:#6E6890;border-top:1px solid #E2DDF3">You get this email because you use ShareShelf. Turn emails off in the app under Profile.<br>ShareShelf · Tallinn, Estonia · hello@shareshelf.ee</td></tr>
</table></td></tr></table></body></html>`;
  const text = `${heading}\n\n${lines.map((l) => l.replace(/<[^>]+>/g, '')).join('\n')}\n\n${cta}: ${link}\n\nTurn emails off in the app under Profile.`;
  return { html, text };
}

async function send(to: string, subject: string, body: { html: string; text: string }) {
  if (!RESEND_API_KEY) return { skipped: 'RESEND_API_KEY is not set' };
  const r = await fetch('https://api.resend.com/emails', {
    method: 'POST',
    headers: { Authorization: `Bearer ${RESEND_API_KEY}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ from: MAIL_FROM, to: [to], subject, html: body.html, text: body.text, reply_to: 'hello@shareshelf.ee' }),
  });
  if (!r.ok) throw new Error(`Resend ${r.status}: ${await r.text()}`);
  return { sent: true };
}

// Claim an event key first, so two calls for the same event cannot both send.
async function claim(event_key: string, booking_id: string, user_id: string, kind: string) {
  const { error } = await admin.from('notification_log').insert({ event_key, booking_id, user_id, kind });
  return !error; // unique violation = already sent
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: cors });
  if (req.method !== 'POST') return json({ error: 'POST only' }, 405);
  try {
    const token = (req.headers.get('Authorization') ?? '').replace(/^Bearer\s+/i, '');
    const { data: auth } = await admin.auth.getUser(token);
    const caller = auth?.user;
    if (!caller) return json({ error: 'Not signed in' }, 401);
    const { type, id } = await req.json();
    if (!['booking', 'message'].includes(type) || typeof id !== 'string') return json({ error: 'Bad request' }, 400);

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
      const preview = m.body ? esc(m.body.length > 200 ? m.body.slice(0, 200) + '…' : m.body) : '<i>Sent a photo</i>';
      return json(await send(to.email, `New message from ${from?.display_name ?? 'ShareShelf user'}`,
        layout(`${from?.display_name ?? 'Someone'} wrote to you`, [`About: <b>${esc(b.items?.title)}</b>`, `“${preview}”`], 'Open the chat', `${APP_URL}#/chat/${b.id}`)));
    }

    // booking events
    const { data: b } = await admin.from('bookings').select('*, items(title)').eq('id', id).single();
    if (!b || ![b.owner_id, b.renter_id].includes(caller.id)) return json({ error: 'Not your booking' }, 403);
    const title = esc(b.items?.title);
    const dates = `${b.start_date} – ${b.end_date}`;
    let toId: string, subject: string, mail: { html: string; text: string };
    const { data: callerProfile } = await admin.from('profiles').select('display_name').eq('id', caller.id).single();
    const who = esc(callerProfile?.display_name ?? 'Someone');

    if (b.status === 'requested' && caller.id === b.renter_id) {
      toId = b.owner_id;
      subject = `New booking request: ${b.items?.title}`;
      mail = layout('You have a new booking request', [`<b>${who}</b> wants to rent <b>${title}</b>.`, `Dates: ${dates} · €${b.total} · deposit €${b.deposit}`, b.renter_message ? `Message: “${esc(b.renter_message)}”` : ''].filter(Boolean), 'Confirm or decline', `${APP_URL}#/rentals`);
    } else if ((b.status === 'confirmed' || b.status === 'declined') && caller.id === b.owner_id) {
      toId = b.renter_id;
      const yes = b.status === 'confirmed';
      subject = yes ? `Booking confirmed: ${b.items?.title}` : `Booking declined: ${b.items?.title}`;
      mail = yes
        ? layout('Your booking is confirmed', [`<b>${who}</b> confirmed <b>${title}</b> for ${dates}.`, b.owner_note ? `Note from the owner: “${esc(b.owner_note)}”` : 'Agree on the handover in the chat.'], 'Open the chat', `${APP_URL}#/chat/${b.id}`)
        : layout('Your booking was declined', [`<b>${who}</b> could not rent out <b>${title}</b> for ${dates}.`, 'Try other dates or a similar item nearby.'], 'Find another item', APP_URL);
    } else if (b.status === 'completed' && caller.id === b.owner_id) {
      toId = b.renter_id;
      subject = `Rental closed: ${b.items?.title}`;
      mail = layout('Thanks for returning the item', [`<b>${who}</b> checked <b>${title}</b> and closed the rental.`, 'How did it go? Your rating helps others trust each other.'], 'Rate the owner', `${APP_URL}#/review/${b.id}`);
    } else {
      return json({ skipped: 'no email for this change' });
    }
    const to = await recipient(toId);
    if (!to.wants || !to.email) return json({ skipped: 'recipient has emails off' });
    if (!(await claim(`${b.id}:${b.status}`, b.id, toId, b.status))) return json({ skipped: 'already sent' });
    return json(await send(to.email, subject, mail));
  } catch (err) {
    console.error(err);
    return json({ error: String((err as Error)?.message ?? err) }, 500);
  }
});
