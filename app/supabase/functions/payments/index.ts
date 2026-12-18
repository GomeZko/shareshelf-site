// ShareShelf "payments" Edge Function: card payments with Stripe Checkout.
//
// The renter pays rent + service fee + deposit in one card authorization (manual capture).
// After the return check the owner's app calls "settle": rent, fee and any damage charge
// are captured and Stripe releases the rest of the hold. If the booking is cancelled or
// declined, "settle" cancels the authorization so nothing is charged.
//
// Owner payouts (Stripe Connect, separate charges and transfers): each owner can connect a
// Stripe account (Accounts v2, recipient configuration, Express Dashboard). After the capture
// the owner's share (rent + any damage charge) is transferred to that account; ShareShelf keeps
// the service fee. If the owner has not connected yet, the payout waits and is sent as soon as
// their account becomes active.
//
// Called two ways:
//   1. By the app with the signed-in user's token:
//      { action: 'checkout' | 'sync' | 'settle', id, damage? }   booking payments
//      { action: 'connect' | 'connect_status' | 'dashboard' }     owner payouts
//   2. By Stripe as a webhook (has a Stripe-Signature header).
// Deploy with "Verify JWT" OFF: Stripe sends no Supabase token, and the app's Google
// tokens are ES256. The function checks the user itself.
//
// Secrets (Supabase > Edge Functions > Secrets):
//   STRIPE_SECRET_KEY      restricted key (rk_test_… / rk_live_…) with write access to
//                          Checkout Sessions, PaymentIntents, Transfers, Accounts (v2),
//                          Account Links and Login Links
//   STRIPE_WEBHOOK_SECRET  whsec_… of the webhook endpoint pointing at this function
// SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY are provided by Supabase automatically.
import { createClient } from 'npm:@supabase/supabase-js@2.119.0';

const SUPABASE_URL = Deno.env.get('SUPABASE_URL')!;
const SERVICE_KEY = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? '';
const STRIPE_KEY = Deno.env.get('STRIPE_SECRET_KEY') ?? '';
const WEBHOOK_SECRET = Deno.env.get('STRIPE_WEBHOOK_SECRET') ?? '';
const STRIPE_VERSION = '2026-09-30.endive';
const STRIPE_V2_VERSION = '2026-11-18.endive'; // Accounts v2 / Account Links v2
const INTEGRATION_ID = 'shareshelf_rental_qhvmtzka';
const APP_URL = 'https://shareshelf.ee/app/';
const LOCAL_APPS = [/^http:\/\/localhost:\d+\/app\/$/, /^http:\/\/127\.0\.0\.1:\d+\/app\/$/];

const cors = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
};
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...cors, 'Content-Type': 'application/json' } });

const admin = createClient(SUPABASE_URL, SERVICE_KEY, { auth: { persistSession: false } });
const cents = (n: number | string) => Math.round(Number(n) * 100);
const tallinnToday = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Tallinn' }).format(new Date());

// ---------- Stripe REST ----------
function form(obj: Record<string, unknown>, prefix = '', out = new URLSearchParams()) {
  for (const [k, v] of Object.entries(obj)) {
    if (v === undefined || v === null) continue;
    const key = prefix ? `${prefix}[${k}]` : k;
    if (Array.isArray(v)) v.forEach((x, i) => typeof x === 'object' ? form(x as Record<string, unknown>, `${key}[${i}]`, out) : out.append(`${key}[${i}]`, String(x)));
    else if (typeof v === 'object') form(v as Record<string, unknown>, key, out);
    else out.append(key, String(v));
  }
  return out;
}
async function stripe(method: 'GET' | 'POST', path: string, body?: Record<string, unknown>, idempotencyKey?: string, opts: { account?: string; version?: string } = {}) {
  const headers: Record<string, string> = { Authorization: `Bearer ${STRIPE_KEY}`, 'Stripe-Version': opts.version ?? STRIPE_VERSION };
  if (opts.account) headers['Stripe-Account'] = opts.account;
  if (body) headers['Content-Type'] = 'application/x-www-form-urlencoded';
  if (idempotencyKey) headers['Idempotency-Key'] = idempotencyKey;
  const r = await fetch(`https://api.stripe.com/v1/${path}`, { method, headers, body: body ? form(body) : undefined });
  const data = await r.json();
  if (!r.ok) throw Object.assign(new Error(data?.error?.message ?? `Stripe error ${r.status}`), { stripe: data?.error, status: r.status });
  return data;
}

// v2 endpoints take and return JSON.
async function stripeV2(method: 'GET' | 'POST', path: string, body?: Record<string, unknown>, query = '') {
  const headers: Record<string, string> = { Authorization: `Bearer ${STRIPE_KEY}`, 'Stripe-Version': STRIPE_V2_VERSION };
  if (body) headers['Content-Type'] = 'application/json';
  const r = await fetch(`https://api.stripe.com/v2/${path}${query}`, { method, headers, body: body ? JSON.stringify(body) : undefined });
  const data = await r.json();
  if (!r.ok) throw Object.assign(new Error(data?.error?.message ?? `Stripe error ${r.status}`), { stripe: data?.error, status: r.status });
  return data;
}

// ---------- webhook signature (https://docs.stripe.com/webhooks#verify-manually) ----------
async function verifySignature(payload: string, header: string) {
  const parts = Object.fromEntries(header.split(',').map((p) => p.split('=', 2)).filter((p) => p.length === 2).map(([k, v]) => [k, v]));
  const t = Number(parts.t);
  const sigs = header.split(',').filter((p) => p.startsWith('v1=')).map((p) => p.slice(3));
  if (!t || !sigs.length || Math.abs(Date.now() / 1000 - t) > 300) return false;
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(WEBHOOK_SECRET), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const mac = new Uint8Array(await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(`${t}.${payload}`)));
  const expected = Array.from(mac, (b) => b.toString(16).padStart(2, '0')).join('');
  return sigs.some((s) => s.length === expected.length && [...s].reduce((d, c, i) => d | (c.charCodeAt(0) ^ expected.charCodeAt(i)), 0) === 0);
}

// ---------- booking payment state ----------
// Reads the Checkout Session and its PaymentIntent from Stripe and stores the result.
async function syncFromSession(sessionId: string) {
  const s = await stripe('GET', `checkout/sessions/${sessionId}?expand[]=payment_intent`);
  const bookingId = s.metadata?.booking_id ?? s.client_reference_id;
  if (!bookingId) return { ignored: 'no booking id' };
  const pi = s.payment_intent;
  const { data: b } = await admin.from('bookings').select('id,payment_status,payment_intent_id').eq('id', bookingId).maybeSingle();
  if (!b) return { ignored: 'unknown booking' };
  if (!pi || typeof pi !== 'object') return { payment_status: b.payment_status };
  // Only move forward: never overwrite captured or released with an older state.
  if (['captured', 'released'].includes(b.payment_status) && b.payment_intent_id === pi.id) return { payment_status: b.payment_status };
  let status: string | null = null;
  if (pi.status === 'requires_capture') status = 'authorized';
  else if (pi.status === 'succeeded') status = 'captured';
  else if (pi.status === 'canceled') status = 'released';
  if (!status) return { payment_status: b.payment_status };
  const patch: Record<string, unknown> = { payment_status: status, payment_intent_id: pi.id, checkout_session_id: s.id };
  if (status === 'authorized') patch.paid_at = new Date().toISOString();
  if (status === 'captured') patch.captured_amount = (pi.amount_received ?? 0) / 100;
  await admin.from('bookings').update(patch).eq('id', bookingId);
  return { payment_status: status };
}

async function handleWebhook(req: Request) {
  const payload = await req.text();
  if (!WEBHOOK_SECRET || !(await verifySignature(payload, req.headers.get('stripe-signature') ?? ''))) {
    return json({ error: 'Invalid signature' }, 400);
  }
  const event = JSON.parse(payload);
  const obj = event.data?.object ?? {};
  switch (event.type) {
    case 'checkout.session.completed':
    case 'checkout.session.async_payment_succeeded':
      await syncFromSession(obj.id);
      break;
    case 'checkout.session.async_payment_failed':
      if (obj.metadata?.booking_id) await admin.from('bookings').update({ payment_status: 'failed' }).eq('id', obj.metadata.booking_id).eq('payment_status', 'unpaid');
      break;
    case 'payment_intent.canceled': // cancelled by us, or the hold expired
      if (obj.metadata?.booking_id) await admin.from('bookings').update({ payment_status: 'released' })
        .eq('id', obj.metadata.booking_id).eq('payment_intent_id', obj.id).eq('payment_status', 'authorized');
      break;
    case 'payment_intent.succeeded':
      if (obj.metadata?.booking_id) await admin.from('bookings').update({ payment_status: 'captured', captured_amount: obj.amount_received / 100 })
        .eq('id', obj.metadata.booking_id).eq('payment_intent_id', obj.id);
      break;
  }
  return json({ received: true });
}

// ---------- app actions ----------
async function checkout(b: any, user: any, returnUrl: string, lang: string) {
  if (b.renter_id !== user.id) return json({ error: 'Only the renter pays for a booking.' }, 403);
  if (b.status !== 'confirmed') return json({ error: 'You can pay after the owner confirms the booking.' }, 409);
  if (b.payment_status === 'authorized' || b.payment_status === 'captured') return json({ error: 'This booking is already paid.' }, 409);
  if (b.start_date > tallinnToday()) return json({ error: `Payment opens on the pickup day, ${b.start_date}.` }, 409);

  // Reuse an open session instead of creating a second one.
  if (b.checkout_session_id) {
    // A session from the other mode (test vs live) cannot be read with this key: start a new one.
    const old = await stripe('GET', `checkout/sessions/${b.checkout_session_id}`).catch(() => null);
    if (old?.status === 'open' && old.url) return json({ url: old.url });
    if (old?.status === 'complete') { await syncFromSession(old.id); return json({ error: 'This booking is already paid.' }, 409); }
  }
  const title = b.items?.title ?? 'Item';
  const meta = { booking_id: b.id };
  const session = await stripe('POST', 'checkout/sessions', {
    mode: 'payment',
    integration_identifier: INTEGRATION_ID,
    client_reference_id: b.id,
    customer_email: user.email ?? undefined,
    locale: ['en', 'et', 'ru'].includes(lang) ? lang : 'auto',
    line_items: [
      { quantity: 1, price_data: { currency: 'eur', unit_amount: cents(b.total), product_data: { name: `Rental: ${title}`, description: `${b.start_date} – ${b.end_date}, ${b.days} day${b.days > 1 ? 's' : ''}` } } },
      { quantity: 1, price_data: { currency: 'eur', unit_amount: cents(b.service_fee), product_data: { name: 'ShareShelf service fee' } } },
      ...(Number(b.deposit) > 0 ? [{ quantity: 1, price_data: { currency: 'eur', unit_amount: cents(b.deposit), product_data: { name: 'Deposit (held, released after the return check)' } } }] : []),
    ],
    payment_intent_data: { capture_method: 'manual', metadata: meta, description: `ShareShelf rental ${b.id}: ${title}` },
    metadata: meta,
    success_url: `${returnUrl}#/paid/${b.id}`,
    cancel_url: `${returnUrl}#/rentals`,
  }, `checkout-${b.id}-${Math.floor(Date.now() / 60000)}`);
  await admin.from('bookings').update({ checkout_session_id: session.id }).eq('id', b.id);
  return json({ url: session.url });
}

async function settle(b: any, user: any, damage: number) {
  if (!b.payment_intent_id || b.payment_status !== 'authorized') return json({ payment_status: b.payment_status });
  if (['cancelled', 'declined'].includes(b.status)) {
    if (![b.renter_id, b.owner_id].includes(user.id)) return json({ error: 'Not your booking.' }, 403);
    await stripe('POST', `payment_intents/${b.payment_intent_id}/cancel`, { cancellation_reason: 'requested_by_customer' }, `cancel-${b.id}`);
    await admin.from('bookings').update({ payment_status: 'released' }).eq('id', b.id);
    return json({ payment_status: 'released' });
  }
  if (b.status !== 'completed') return json({ error: 'The rental is not finished yet.' }, 409);
  if (b.owner_id !== user.id) return json({ error: 'Only the owner closes the rental.' }, 403);
  const charge = Math.min(Math.max(Number(damage) || 0, 0), Number(b.deposit));
  const amount = cents(b.total) + cents(b.service_fee) + cents(charge);
  try {
    const pi = await stripe('POST', `payment_intents/${b.payment_intent_id}/capture`, { amount_to_capture: amount }, `capture-${b.id}`);
    await admin.from('bookings').update({ payment_status: 'captured', captured_amount: pi.amount_received / 100, damage_charge: charge }).eq('id', b.id);
    const payout = await payOwner(b, typeof pi.latest_charge === 'string' ? pi.latest_charge : pi.latest_charge?.id ?? null, charge)
      .catch((err) => { console.error('payout', err); return null; });
    return json({ payment_status: 'captured', captured: pi.amount_received / 100, released: (pi.amount - pi.amount_received) / 100, payout: payout ? { status: payout.status, amount: Number(payout.amount) } : null });
  } catch (err) {
    // Usually the hold expired. Nothing was charged; the team settles this one by hand.
    await admin.from('bookings').update({ payment_status: 'failed' }).eq('id', b.id);
    return json({ error: `The card hold could not be charged (${(err as Error).message}). Please contact support@shareshelf.ee.` }, 402);
  }
}

// ---------- owner payouts (Stripe Connect) ----------
// Reads the transfers capability from Stripe and stores it. Never trust a cached "active"
// right before moving money.
async function refreshAccount(userId: string) {
  const { data: acc } = await admin.from('payout_accounts').select('*').eq('user_id', userId).maybeSingle();
  if (!acc) return null;
  const a = await stripeV2('GET', `core/accounts/${acc.stripe_account_id}`, undefined, '?include[0]=configuration.recipient&include[1]=requirements');
  const cap = a?.configuration?.recipient?.capabilities?.stripe_balance?.stripe_transfers?.status;
  const status = cap === 'active' ? 'active' : cap === 'pending' || !cap ? 'pending' : 'restricted';
  const due = (a?.requirements?.entries ?? []).filter((e: any) => ['currently_due', 'past_due'].includes(e?.minimum_deadline?.status)).length;
  if (status !== acc.status) await admin.from('payout_accounts').update({ status, updated_at: new Date().toISOString() }).eq('user_id', userId);
  return { ...acc, status, due };
}

// Sends one payout if the owner's account can receive it; otherwise leaves it waiting.
async function sendPayout(p: any, acc: any) {
  if (p.status === 'sent') return p;
  if (!acc || acc.status !== 'active') return p;
  try {
    const tr = await stripe('POST', 'transfers', {
      amount: cents(p.amount), currency: 'eur', destination: acc.stripe_account_id,
      ...(p.charge_id ? { source_transaction: p.charge_id } : {}),
      transfer_group: p.booking_id, description: `ShareShelf rental ${p.booking_id}`,
      metadata: { booking_id: p.booking_id },
    }, `transfer-${p.booking_id}`);
    const patch = { status: 'sent', transfer_id: tr.id, sent_at: new Date().toISOString() };
    await admin.from('payouts').update(patch).eq('booking_id', p.booking_id);
    return { ...p, ...patch };
  } catch (err) {
    console.error('transfer', p.booking_id, err);
    await admin.from('payouts').update({ status: 'failed' }).eq('booking_id', p.booking_id);
    return { ...p, status: 'failed' };
  }
}

// After a capture: record what the owner gets (rent + damage charge) and try to send it.
async function payOwner(b: any, chargeId: string | null, damage: number) {
  const amount = Number(b.total) + damage;
  await admin.from('payouts').upsert({ booking_id: b.id, owner_id: b.owner_id, amount, charge_id: chargeId }, { onConflict: 'booking_id', ignoreDuplicates: true });
  const { data: p } = await admin.from('payouts').select('*').eq('booking_id', b.id).single();
  const acc = await refreshAccount(b.owner_id).catch((err) => { console.error('account', err); return null; });
  return await sendPayout(p, acc);
}

async function connect(user: any, returnUrl: string) {
  let { data: acc } = await admin.from('payout_accounts').select('*').eq('user_id', user.id).maybeSingle();
  if (!acc) {
    if (!user.email) return json({ error: 'Your account has no email address.' }, 400);
    const { data: prof } = await admin.from('profiles').select('display_name').eq('id', user.id).single();
    const a = await stripeV2('POST', 'core/accounts', {
      contact_email: user.email,
      display_name: prof?.display_name ?? undefined,
      dashboard: 'express',
      identity: { country: 'ee' },
      defaults: { currency: 'eur', responsibilities: { fees_collector: 'application', losses_collector: 'application' } },
      configuration: { recipient: { capabilities: { stripe_balance: { stripe_transfers: { requested: true } } } } },
      metadata: { user_id: user.id },
      include: ['configuration.recipient'],
    });
    const { data: row, error } = await admin.from('payout_accounts').insert({ user_id: user.id, stripe_account_id: a.id }).select().single();
    if (error) { // two taps at once: keep the first account
      const { data: first } = await admin.from('payout_accounts').select('*').eq('user_id', user.id).single();
      acc = first;
    } else acc = row;
  }
  const link = await stripeV2('POST', 'core/account_links', {
    account: acc.stripe_account_id,
    use_case: { type: 'account_onboarding', account_onboarding: { return_url: `${returnUrl}#/payouts`, refresh_url: `${returnUrl}#/payouts/refresh` } },
  });
  return json({ url: link.url });
}

// Captured rentals that never got a payout row (closed before payouts existed, or the payout
// step failed before writing anything). Creates the missing rows so they can be sent.
// Only payments this Stripe key can read are back-filled: a test-mode payment never turns
// into a live transfer.
async function backfillPayouts(ownerId: string) {
  const { data: rows } = await admin.from('bookings')
    .select('id, owner_id, total, damage_charge, payment_intent_id, payouts(booking_id)')
    .eq('owner_id', ownerId).eq('status', 'completed').eq('payment_status', 'captured')
    .not('payment_intent_id', 'is', null);
  let added = 0;
  for (const b of rows ?? []) {
    const has = Array.isArray(b.payouts) ? b.payouts.length > 0 : !!b.payouts;
    if (has) continue;
    const pi = await stripe('GET', `payment_intents/${b.payment_intent_id}`).catch(() => null);
    if (!pi || pi.status !== 'succeeded') continue;
    const chargeId = typeof pi.latest_charge === 'string' ? pi.latest_charge : pi.latest_charge?.id ?? null;
    const { error } = await admin.from('payouts').upsert(
      { booking_id: b.id, owner_id: b.owner_id, amount: Number(b.total) + Number(b.damage_charge || 0), charge_id: chargeId },
      { onConflict: 'booking_id', ignoreDuplicates: true });
    if (!error) added++;
  }
  return added;
}

// Daily automatic payouts with the shortest delay Stripe allows for the account
// (Balance Settings API, https://docs.stripe.com/connect/manage-payout-schedule). Set once per
// account; payout_accounts.daily_payouts (019) remembers it. Needs "Balance settings: write"
// on the restricted key. A failure only means the account keeps Stripe's default schedule.
async function dailyPayouts(acc: any) {
  if (!acc || acc.status !== 'active' || acc.daily_payouts) return;
  try {
    await stripe('POST', 'balance_settings', { payments: { payouts: { schedule: { interval: 'daily' } } } },
      `daily-${acc.stripe_account_id}`, { account: acc.stripe_account_id, version: STRIPE_V2_VERSION });
    await admin.from('payout_accounts').update({ daily_payouts: true }).eq('user_id', acc.user_id);
  } catch (err) {
    console.error('balance_settings', acc.stripe_account_id, err);
  }
}

async function connectStatus(user: any) {
  const acc = await refreshAccount(user.id);
  if (!acc) return json({ status: 'none' });
  await dailyPayouts(acc);
  await backfillPayouts(user.id).catch((err) => console.error('backfill', err));
  let sent = 0;
  if (acc.status === 'active') {
    const { data: waiting } = await admin.from('payouts').select('*').eq('owner_id', user.id).in('status', ['waiting', 'failed']);
    for (const p of waiting ?? []) if ((await sendPayout(p, acc)).status === 'sent') sent++;
  }
  return json({ status: acc.status, due: acc.due, sent });
}

async function dashboard(user: any) {
  const { data: acc } = await admin.from('payout_accounts').select('*').eq('user_id', user.id).maybeSingle();
  if (!acc) return json({ error: 'Set up payouts first.' }, 409);
  const l = await stripe('POST', `accounts/${acc.stripe_account_id}/login_links`, {});
  return json({ url: l.url });
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: cors });
  if (req.method !== 'POST') return json({ error: 'POST only' }, 405);
  if (!STRIPE_KEY) return json({ error: 'Payments are not set up yet (STRIPE_SECRET_KEY is missing).' }, 503);
  try {
    if (req.headers.get('stripe-signature')) return await handleWebhook(req);

    const token = (req.headers.get('authorization') ?? '').replace(/^Bearer\s+/i, '');
    const { data: auth } = await admin.auth.getUser(token);
    const user = auth?.user;
    if (!user) return json({ error: 'Sign in first.' }, 401);

    const { action, id, damage, return_url, locale } = await req.json().catch(() => ({}));
    const ret = typeof return_url === 'string' && LOCAL_APPS.some((re) => re.test(return_url)) ? return_url : APP_URL;
    if (action === 'connect') return await connect(user, ret);
    if (action === 'connect_status') return await connectStatus(user);
    if (action === 'dashboard') return await dashboard(user);
    if (typeof id !== 'string') return json({ error: 'Missing booking id' }, 400);
    const { data: b } = await admin.from('bookings').select('*, items(title)').eq('id', id).maybeSingle();
    if (!b || ![b.renter_id, b.owner_id].includes(user.id)) return json({ error: 'Booking not found' }, 403);

    if (action === 'checkout') return await checkout(b, user, ret, typeof locale === 'string' ? locale : 'auto');
    if (action === 'sync') {
      if (!b.checkout_session_id) return json({ payment_status: b.payment_status });
      return json(await syncFromSession(b.checkout_session_id));
    }
    if (action === 'settle') return await settle(b, user, damage);
    return json({ error: 'Unknown action' }, 400);
  } catch (err) {
    console.error('payments', err);
    return json({ error: (err as Error).message ?? 'Payment error' }, 500);
  }
});
