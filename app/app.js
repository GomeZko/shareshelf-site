// ShareShelf pilot web app.
// Plain ES modules, no build step. Data and photos live in Supabase (see supabase/schema.sql).
import { createClient } from 'https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2.119.0/+esm';
import { SUPABASE_URL, SUPABASE_ANON_KEY } from './config.js';
import { t, getLang, setLang, locale } from './i18n.js?v=43';
import { agreementHtml } from './agreement.js?v=43';
import { myPos, coarse, inTallinn, locate, locateError, turnOn, turnOff, restore, distanceKm, distanceText, farAway, useDistrict, fromHome } from './geo.js?v=43';
import { statsHtml, mountTeamItems, mountWeekly, mountSources, reasonText } from './pilot.js?v=43';

// The ?v= this file was loaded with. version.txt holds the same number for the live release;
// open tabs compare the two and offer to reload.
const APP_VERSION = new URL(import.meta.url).searchParams.get('v');

const CATEGORIES = ['Tools', 'Camping', 'Sports', 'Photo & video', 'Electronics', 'Party', 'Home', 'Other'];
const DISTRICTS = ['Kesklinn', 'Põhja-Tallinn', 'Kristiine', 'Mustamäe', 'Haabersti', 'Nõmme', 'Lasnamäe', 'Pirita', 'Other'];
const MAX_PHOTOS = 5;
const MAX_DAYS = 5;          // pilot: a card hold lasts about 5 days (see supabase/005_payments.sql)
const FEE_RATE = 0.125;      // service fee paid by the renter, same as in the database
const PAY_TEXT = {
  authorized: 'Paid · deposit held on card', captured: 'Paid', released: 'Card hold released', failed: 'Payment problem',
};
const CHECKLIST = [
  ['works', 'The item works'],
  ['complete', 'All parts and accessories are there'],
  ['damage', 'No new damage'],
  ['clean', 'Clean and ready to use'],
];
const STATUS_TEXT = {
  requested: 'Requested', confirmed: 'Confirmed', declined: 'Declined', cancelled: 'Cancelled',
  picked_up: 'In use', completed: 'Completed',
};

const view = document.getElementById('view');
const tabs = document.getElementById('tabs');
const toastEl = document.getElementById('toast');

let sb = null;
let me = null;        // auth user
// Listings are translated automatically (supabase/016_translations.sql). Owners, and anyone who taps
// "Show original", see the owner's own words.
const showOriginal = new Set();
const trOf = (it) => (it && it.owner_id !== me?.id && !showOriginal.has(it.id) && it.tr?.[getLang()]) || null;
// Bookings load the item title together with its translation into the reader's language.
const ITEM_T = () => `title,tr_title:tr->${getLang()}->>title`;
const bookingTitle = (b) => (b.owner_id !== me?.id && b.items?.tr_title) || b.items?.title || t('Item');
let profile = null;   // public.profiles row
let chatChannel = null, openChatId = null, inboxChannel = null;
let unreadByBooking = {};

// ---------- helpers ----------
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const eur = (n) => '€' + Number(n).toFixed(Number(n) % 1 ? 2 : 0);
const today = () => { const d = new Date(); return new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 10); };
const daysBetween = (a, b) => Math.round((new Date(b) - new Date(a)) / 86400000) + 1;
const initials = (name) => String(name || '?').trim().split(/\s+/).slice(0, 2).map((w) => w[0]).join('').toUpperCase();
const fmtDate = (d) => new Date(d + 'T00:00:00').toLocaleDateString(locale(), { day: 'numeric', month: 'short' });

function toast(msg, isError = false) {
  toastEl.textContent = msg;
  toastEl.className = 'toast' + (isError ? ' error' : '');
  toastEl.hidden = false;
  clearTimeout(toast.t);
  toast.t = setTimeout(() => { toastEl.hidden = true; }, isError ? 5000 : 2800);
}
function fail(err, fallback = 'Something went wrong. Please try again.') {
  console.error(err);
  let msg = err?.message || fallback;
  if (/DATES_TAKEN/.test(msg)) msg = 'These dates are already booked. Pick other dates.';
  else if (/TEAM_ONLY/.test(msg)) msg = 'This page is for the ShareShelf team.';
  else if (/OWNER_UNVERIFIED_LIMIT/.test(msg)) msg = 'Without verification you can list up to 3 items. Verify with Stripe in your profile to list more.';
  else if (/OWNER_NOT_VERIFIED_CONFIRM/.test(msg)) msg = 'Verify your identity with Stripe to confirm this request.';
  else if (/OWNER_NOT_VERIFIED/.test(msg)) msg = 'Verify your identity with Stripe first: Profile → Verification and payouts.';
  toast(t(msg), true);
}
const verifiedBadge = (p) => p?.verified_at ? ` <span class="verified" title="${t('Identity verified by Stripe')}">✓ ${t('Verified')}</span>` : '';
function setView(html) {
  view.innerHTML = html;
  view.focus({ preventScroll: true });
  window.scrollTo(0, 0);
}
function busy(btn, on, text) {
  if (!btn) return;
  if (on) { btn.dataset.label = btn.textContent; btn.textContent = text || t('Please wait…'); btn.disabled = true; }
  else { btn.textContent = btn.dataset.label || btn.textContent; btn.disabled = false; }
}

// Signed URLs for private photo buckets, cached for the session.
const urlCache = new Map();
async function photoUrls(bucket, paths) {
  const missing = paths.filter((p) => !urlCache.has(bucket + '/' + p));
  if (missing.length) {
    const { data, error } = await sb.storage.from(bucket).createSignedUrls(missing, 60 * 60 * 6);
    if (error) throw error;
    data.forEach((d) => { if (d.signedUrl) urlCache.set(bucket + '/' + d.path, d.signedUrl); });
  }
  return paths.map((p) => urlCache.get(bucket + '/' + p)).filter(Boolean);
}

// Resize photos on the phone before upload: max 1280 px, JPEG. Phone photos are often 3–8 MB.
async function compress(file) {
  try {
    const bmp = await createImageBitmap(file, { imageOrientation: 'from-image' });
    const scale = Math.min(1, 1280 / Math.max(bmp.width, bmp.height));
    const canvas = document.createElement('canvas');
    canvas.width = Math.round(bmp.width * scale);
    canvas.height = Math.round(bmp.height * scale);
    canvas.getContext('2d').drawImage(bmp, 0, 0, canvas.width, canvas.height);
    const blob = await new Promise((res) => canvas.toBlob(res, 'image/jpeg', 0.82));
    return blob || file;
  } catch {
    return file; // unsupported format: upload as is
  }
}

// Photo picker: one button opens the camera, the other the gallery or files.
function photoPicker(id, label) {
  return `
    <div class="stack">
      <span class="small" style="font-weight:600">${esc(label)}</span>
      <div class="photo-pick">
        <label class="btn secondary" for="${id}-cam">${t('Take photo')}</label>
        <input class="sr-only" id="${id}-cam" type="file" accept="image/*" capture="environment">
        <label class="btn secondary" for="${id}-files">${t('Choose files')}</label>
        <input class="sr-only" id="${id}-files" type="file" accept="image/*" multiple>
      </div>
      <div class="previews" id="${id}-previews"></div>
      <small class="muted" id="${id}-hint">${t('Up to {n} photos.', { n: MAX_PHOTOS })}</small>
    </div>`;
}
function bindPhotoPicker(id, files) {
  const box = document.getElementById(id + '-previews');
  const render = () => {
    box.innerHTML = files.map((f, i) => `<div class="preview"><img src="${URL.createObjectURL(f)}" alt="${t('Photo {n}', { n: i + 1 })}"><button type="button" data-rm="${i}" aria-label="${t('Remove photo {n}', { n: i + 1 })}">×</button></div>`).join('');
  };
  const add = async (list) => {
    for (const f of list) {
      if (files.length >= MAX_PHOTOS) { toast(t('You can add up to {n} photos.', { n: MAX_PHOTOS }), true); break; }
      if (!f.type.startsWith('image/')) continue;
      files.push(await compress(f));
    }
    render();
  };
  ['cam', 'files'].forEach((k) => {
    const input = document.getElementById(`${id}-${k}`);
    input.addEventListener('change', async () => { await add([...input.files]); input.value = ''; });
  });
  box.addEventListener('click', (e) => {
    const i = e.target.dataset?.rm;
    if (i !== undefined) { files.splice(Number(i), 1); render(); }
  });
}
async function uploadPhotos(bucket, prefix, files) {
  const paths = [];
  for (let i = 0; i < files.length; i++) {
    const path = `${prefix}/${Date.now()}-${i}.jpg`;
    const { error } = await sb.storage.from(bucket).upload(path, files[i], { contentType: 'image/jpeg', upsert: false });
    if (error) throw error;
    paths.push(path);
  }
  return paths;
}

// Invite links: shareshelf.ee/app/?ref=<first 8 characters of the inviter's id>.
const inviteUrl = (hash = '') => `https://shareshelf.ee/app/?ref=${me.id.slice(0, 8)}${hash}`;
async function shareLink(url, text) {
  if (navigator.share) { try { await navigator.share({ title: 'ShareShelf', text, url }); return; } catch (err) { if (err?.name === 'AbortError') return; } }
  try { await navigator.clipboard.writeText(url); toast(t('Link copied.')); } catch { prompt('', url); }
}
// A new account remembers who invited it (once, checked by the database).
async function claimReferral() {
  let code = null;
  try { code = localStorage.getItem('ss-ref'); localStorage.removeItem('ss-ref'); } catch { return; }
  if (code && /^[0-9a-f]{8}$/.test(code) && !me.id.startsWith(code)) await sb.rpc('set_referrer', { p_code: code }).catch(() => {});
}

// Campaign links (?src=fb-groups): the first source this browser saw is saved once for a new account.
// The landing page stores it under the same key. See supabase/020_sources.sql.
const SRC_RE = /^[a-z0-9][a-z0-9-]{0,39}$/;
function rememberSource(src) {
  const v = String(src).toLowerCase().trim();
  try { if (SRC_RE.test(v) && !localStorage.getItem('ss-src')) localStorage.setItem('ss-src', v); } catch { /* private mode */ }
}
async function claimSource() {
  let src = null;
  try { src = localStorage.getItem('ss-src'); } catch { return; }
  if (!src || !SRC_RE.test(src)) return;
  const { error } = await sb.rpc('set_source', { p_src: src });
  if (!error) { try { localStorage.removeItem('ss-src'); } catch { /* private mode */ } }
}

// Email notification: ask the notify Edge Function to email the other person. Never blocks the app.
function notify(type, id) {
  sb.functions.invoke('notify', { body: { type, id } })
    .then(({ data, error }) => { if (error) console.warn('notify', error); else console.debug('notify', data); })
    .catch((err) => console.warn('notify', err));
}

// Card payments go through the payments Edge Function (Stripe Checkout).
async function pay(action, id, extra = {}) {
  const { data, error } = await sb.functions.invoke('payments', { body: { action, id, ...extra } });
  if (error) {
    let msg = error.message;
    try { msg = (await error.context.json()).error || msg; } catch { /* keep the generic message */ }
    throw new Error(msg);
  }
  return data;
}
const totalToPay = (b) => Number(b.total) + Number(b.service_fee) + Number(b.deposit);

// Owner actions on a listing. Delete asks for a second tap instead of a dialog.
async function removeItem(item, btn, after) {
  if (btn.dataset.armed !== '1') {
    const label = btn.textContent;
    btn.dataset.armed = '1'; btn.textContent = t('Tap again to delete'); btn.classList.add('armed');
    setTimeout(() => { if (btn.isConnected && btn.dataset.armed === '1') { btn.dataset.armed = ''; btn.textContent = label; btn.classList.remove('armed'); } }, 4000);
    return;
  }
  btn.disabled = true;
  const { error } = await sb.from('items').delete().eq('id', item.id);
  if (!error) {
    if (item.photo_paths?.length) await sb.storage.from('item-photos').remove(item.photo_paths);
    toast(t('Listing deleted.'));
    return after();
  }
  if (/ITEM_HAS_ACTIVE_BOOKINGS/.test(error.message)) {
    btn.disabled = false;
    return fail({ message: 'This item has an active booking. Finish or decline it first, then delete the listing.' });
  }
  if (/ITEM_HAS_BOOKINGS/.test(error.message)) {
    const { error: e2 } = await sb.from('items').update({ archived: true }).eq('id', item.id);
    if (e2) { btn.disabled = false; return fail(/ACTIVE/.test(e2.message) ? { message: 'This item has an active booking. Finish or decline it first.' } : e2); }
    toast(t('Removed from the catalogue. Past rentals, chats and ratings are kept.'));
    return after();
  }
  btn.disabled = false;
  fail(error);
}
// Listings hide themselves after 30 days without changes (supabase/012_auto_hide.sql).
const daysLeft = (i) => Math.max(0, Math.ceil((new Date(i.renewed_at).getTime() + 30 * 86400000 - Date.now()) / 86400000));
async function renewItem(item, after) {
  const { error } = await sb.from('items').update({ renewed_at: new Date().toISOString() }).eq('id', item.id); // the database sets the real time
  if (error) { fail(error); return; }
  toast(t('Extended for 30 days.'));
  after();
}
async function toggleItem(item, after) {
  const { error } = await sb.from('items').update({ is_active: !item.is_active }).eq('id', item.id);
  if (error) { fail(error); return; }
  toast(t(item.is_active ? 'Hidden from the catalogue. You can show it again any time.' : 'Your item is back in the catalogue.'));
  after();
}

// ---------- routing ----------
const routes = [
  [/^\/$/, renderHome],
  [/^\/login$/, renderLogin],
  [/^\/welcome$/, renderWelcome],
  [/^\/item\/([\w-]+)$/, renderItem],
  [/^\/new$/, () => renderNew()],
  [/^\/edit\/([\w-]+)$/, (id) => renderNew(id)],
  [/^\/rentals$/, renderRentals],
  [/^\/paid\/([\w-]+)$/, renderPaid],
  [/^\/handover\/([\w-]+)\/(pickup|return)$/, renderHandover],
  [/^\/review\/([\w-]+)$/, renderReview],
  [/^\/chat\/([\w-]+)$/, renderChat],
  [/^\/agreement\/([\w-]+)$/, renderAgreement],
  [/^\/me$/, renderMe],
  [/^\/wanted\/new$/, renderWantedNew],
  [/^\/pilot$/, renderPilot],
  [/^\/payouts$/, renderPayoutsReturn],
  [/^\/payouts\/refresh$/, () => startPayouts()],
];
async function router() {
  const path = (location.hash.replace(/^#/, '') || '/').split('?')[0];
  if (!me && path !== '/login' && path !== '/welcome') { location.hash = '#/login'; return; }
  tabs.hidden = !me || path === '/welcome';
  if (chatChannel && !path.startsWith('/chat/')) { sb.removeChannel(chatChannel); chatChannel = null; openChatId = null; }
  const tab = path.startsWith('/new') ? 'new' : path.startsWith('/edit') ? 'me' : /^\/(rentals|paid|handover|review|chat|agreement)/.test(path) ? 'rentals' : /^\/(me|payouts|pilot)/.test(path) ? 'me' : 'home';
  tabs.querySelectorAll('a').forEach((a) => a.setAttribute('aria-current', a.dataset.tab === tab ? 'page' : 'false'));
  for (const [re, fn] of routes) {
    const m = path.match(re);
    if (m) {
      try { await fn(...m.slice(1)); } catch (err) { fail(err); }
      return;
    }
  }
  location.hash = '#/';
}

// ---------- login ----------
async function renderLogin() {
  if (me) { location.hash = '#/'; return; }
  if (!seenWelcome()) { location.hash = '#/welcome'; return; }
  setView(`
    <section class="hero-login">
      <h1>${t('Rent it. Use it. Return it.')}</h1>
      <p>${t('Borrow everyday things from people nearby in Tallinn, or earn from gear you rarely use.')}</p>
    </section>
    <div class="segmented" role="group" aria-label="Account">
      <button type="button" id="m-in" aria-pressed="true">${t('Sign in')}</button>
      <button type="button" id="m-up" aria-pressed="false">${t('Create account')}</button>
    </div>
    <button type="button" class="btn secondary block google" id="google">
      <svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true"><path fill="#4285F4" d="M23.5 12.3c0-.8-.1-1.6-.2-2.3H12v4.4h6.5a5.6 5.6 0 0 1-2.4 3.6v3h3.9c2.2-2.1 3.5-5.1 3.5-8.7z"/><path fill="#34A853" d="M12 24c3.2 0 6-1.1 7.9-2.9l-3.9-3c-1.1.7-2.4 1.2-4 1.2-3.1 0-5.7-2.1-6.6-4.9h-4v3.1A12 12 0 0 0 12 24z"/><path fill="#FBBC05" d="M5.4 14.4a7.2 7.2 0 0 1 0-4.7V6.6h-4a12 12 0 0 0 0 10.9l4-3.1z"/><path fill="#EA4335" d="M12 4.8c1.8 0 3.3.6 4.6 1.8l3.4-3.4A12 12 0 0 0 1.4 6.6l4 3.1C6.3 6.9 8.9 4.8 12 4.8z"/></svg>
      <span id="g-label">${t('Continue with Google')}</span>
    </button>
    <p class="muted small center">${t('or use your email')}</p>
    <form id="auth" class="stack card">
      <label class="field" id="name-wrap" hidden>${t('Your first name')}<input id="name" autocomplete="given-name" maxlength="60"></label>
      <label class="field">${t('Email')}<input id="email" type="email" autocomplete="email" required></label>
      <label class="field">${t('Password')}<input id="pw" type="password" autocomplete="current-password" minlength="6" required><small>${t('At least 6 characters.')}</small></label>
      <button class="btn block" id="go">${t('Sign in')}</button>
    </form>
    <p class="muted small center"><a href="#/welcome">${t('How ShareShelf works')}</a></p>
    <p class="muted small center">${t('ShareShelf pilot. Read our <a href="../terms.html">terms</a> and <a href="../privacy.html">privacy notice</a>.')}</p>`);
  let mode = 'in';
  const setMode = (m) => {
    mode = m;
    document.getElementById('m-in').setAttribute('aria-pressed', m === 'in');
    document.getElementById('m-up').setAttribute('aria-pressed', m === 'up');
    document.getElementById('name-wrap').hidden = m === 'in';
    document.getElementById('name').required = m === 'up';
    document.getElementById('pw').autocomplete = m === 'in' ? 'current-password' : 'new-password';
    document.getElementById('go').textContent = t(m === 'in' ? 'Sign in' : 'Create account');
  };
  document.getElementById('google').onclick = async () => {
    const btn = document.getElementById('google'), label = document.getElementById('g-label');
    btn.disabled = true; label.textContent = t('Opening Google…');
    const { error } = await sb.auth.signInWithOAuth({
      provider: 'google',
      options: { redirectTo: location.origin + location.pathname },
    });
    if (error) {
      btn.disabled = false; label.textContent = t('Continue with Google');
      fail(/not enabled|Unsupported provider/i.test(error.message) ? { message: 'Google sign-in is not switched on yet. Please use email for now.' } : error);
    }
  };
  document.getElementById('m-in').onclick = () => setMode('in');
  document.getElementById('m-up').onclick = () => setMode('up');
  document.getElementById('auth').addEventListener('submit', async (e) => {
    e.preventDefault();
    const btn = document.getElementById('go');
    const email = document.getElementById('email').value.trim();
    const password = document.getElementById('pw').value;
    busy(btn, true);
    try {
      if (mode === 'up') {
        const display_name = document.getElementById('name').value.trim();
        const { data, error } = await sb.auth.signUp({ email, password, options: { data: { display_name } } });
        if (error) throw error;
        if (!data.session) { toast(t('Account created. Check your email to confirm, then sign in.')); setMode('in'); return; }
      } else {
        const { error } = await sb.auth.signInWithPassword({ email, password });
        if (error) throw error;
      }
    } catch (err) { fail(err); } finally { busy(btn, false); }
  });
}

// ---------- first-run walkthrough ----------
// One rental tag travels through the five steps and collects a stamp on each slide.
const seenWelcome = () => { try { return localStorage.getItem('ss-onboarded') === '1'; } catch { return true; } };
const WELCOME = [
  { h: 'Borrow from your neighbours', p: 'Find tools, tents, cameras and more a few streets away. You pay per day, not the full price.' },
  { h: 'Book, then pay on pickup day', p: 'The owner confirms your dates. On pickup day you pay the rent by card. The deposit is only held on your card, not charged.' },
  { h: 'Check the item together', p: 'Meet the owner, tick the checklist and take a few photos. It records the condition for both of you.' },
  { h: 'Return it, get the hold back', p: 'The owner checks the item and closes the rental. The deposit hold is released and you rate each other.' },
  { h: 'Rent out what you rarely use', p: 'List an item in a minute. When someone wants it, verify once with Stripe, and the rent goes straight to your bank account.' },
];
const TENT_SVG = `<svg viewBox="0 0 120 80" aria-hidden="true"><path d="M10 70 60 10l50 60z" fill="var(--brand)" stroke="var(--line)" stroke-width="3" stroke-linejoin="round"/><path d="M60 10 46 70h28z" fill="var(--sun)" stroke="var(--line)" stroke-width="3" stroke-linejoin="round"/><path d="M4 70h112" stroke="var(--line)" stroke-width="3" stroke-linecap="round"/></svg>`;
// One short picture per step. The CSS animates it once; without animations the final picture shows right away.
const LOCK_SVG = (open) => `<svg class="sc-lock${open ? ' open' : ''}" viewBox="0 0 52 60"><path class="shackle" d="M15 30V19a11 11 0 0 1 22 0v11" fill="none" stroke="var(--on-bright)" stroke-width="5" stroke-linecap="round"/><rect x="6" y="27" width="40" height="29" rx="8" fill="var(--sun)" stroke="var(--on-bright)" stroke-width="3"/><circle cx="26" cy="41" r="4" fill="var(--on-bright)"/></svg>`;
function tagScene(step) {
  if (step === 0) { // the nearest item moves to the top
    const row = (cls, dist, pic = '') => `<div class="sc-row ${cls}"><i>${pic}</i><u></u><b>${dist}</b></div>`;
    return `<div class="sc-list">${row('r1', t('less than 1 km'), TENT_SVG)}${row('r2', t('≈ {n} km', { n: 2 }))}${row('r3', t('≈ {n} km', { n: 5 }))}</div>`;
  }
  if (step === 1) return `<div class="sc-pay"><div class="sc-cal">${Array.from({ length: 15 }, (_, i) => `<i${i === 6 ? ' class="d1"' : i === 7 ? ' class="d2"' : ''}></i>`).join('')}</div>${LOCK_SVG(false)}</div>`;
  if (step === 2) return `${TENT_SVG}<span class="sc-frame"></span><span class="sc-flash"></span>`;
  if (step === 3) return `<div class="sc-back">${LOCK_SVG(true)}<div class="sc-stars">${'<i>★</i>'.repeat(5)}</div></div>`;
  return `<div class="sc-shop"><i></i><i></i><i></i><i class="mine">${TENT_SVG}</i></div>`;
}
function countUp(el, to) {
  if (!el || matchMedia('(prefers-reduced-motion:reduce)').matches) return;
  const t0 = performance.now() + 700;
  const tick = (now) => {
    if (!el.isConnected) return;
    const k = Math.min(1, Math.max(0, (now - t0) / 900));
    el.textContent = eur(Math.round(to * k));
    if (k < 1) requestAnimationFrame(tick);
  };
  el.textContent = eur(0);
  requestAnimationFrame(tick);
}
function tagBody(step) {
  const line = (a, b) => `<div class="tag-line"><span>${a}</span><b>${b}</b></div>`;
  const tick = (a) => `<div class="tag-check"><span aria-hidden="true">✓</span>${a}</div>`;
  if (step === 0) return line(t('Deposit'), eur(30)) + line(t('Distance'), t('less than 1 km'));
  if (step === 1) return line(t('Rent, 2 days'), eur(16)) + line(t('Deposit held'), eur(30)) + `<i class="stamp">${t('Paid')}</i>`;
  if (step === 2) return tick(t('The item works')) + tick(t('All parts and accessories are there')) + tick(t('Photos taken'));
  if (step === 3) return line(t('Deposit hold'), t('released')) + line(t('Your rating'), '★★★★★') + `<i class="stamp">${t('Returned')}</i>`;
  return line(t('You earn'), `<span class="earn" id="w-earn">${eur(16)}</span>`) + line(t('Paid to'), t('your bank')) + `<i class="stamp mint">✓ ${t('Verified')}</i>`;
}
async function renderWelcome() {
  let step = 0;
  setView(`<section class="welcome" aria-roledescription="carousel" aria-label="${t('How ShareShelf works')}">
    <div class="welcome-top"><span class="muted small" id="w-count"></span><button class="link" id="w-skip">${t('Skip')}</button></div>
    <div class="tag-stage"><article class="tag" id="w-tag" aria-hidden="true">
      <span class="tag-hole"></span>
      <div class="tag-pic" id="w-pic"></div>
      <div class="tag-head"><b>${t('Tent for 4')}</b><span class="tag-price">${eur(8)} <small>${t('per day')}</small></span></div>
      <div class="tag-body" id="w-body"></div>
    </article></div>
    <div class="welcome-text" aria-live="polite"><h1 id="w-h"></h1><p id="w-p"></p></div>
    <div class="dots" role="tablist">${WELCOME.map((_, i) => `<button role="tab" data-i="${i}" aria-label="${t('Step {n} of {total}', { n: i + 1, total: WELCOME.length })}"></button>`).join('')}</div>
    <button class="btn block" id="w-next"></button>
  </section>`);
  const done = () => { try { localStorage.setItem('ss-onboarded', '1'); } catch { /* private mode */ } location.hash = me ? '#/' : '#/login'; };
  const show = (i) => {
    step = Math.max(0, Math.min(WELCOME.length - 1, i));
    const tag = document.getElementById('w-tag'); if (!tag) return;
    tag.dataset.step = step;
    document.getElementById('w-pic').innerHTML = tagScene(step);
    document.getElementById('w-body').innerHTML = tagBody(step);
    countUp(document.getElementById('w-earn'), 16);
    document.getElementById('w-h').textContent = t(WELCOME[step].h);
    document.getElementById('w-p').textContent = t(WELCOME[step].p);
    document.getElementById('w-count').textContent = t('Step {n} of {total}', { n: step + 1, total: WELCOME.length });
    document.querySelectorAll('.dots button').forEach((b, k) => b.setAttribute('aria-selected', k === step));
    const last = step === WELCOME.length - 1;
    document.getElementById('w-next').textContent = t(last ? (me ? 'Got it' : 'Get started') : 'Next');
    document.getElementById('w-skip').hidden = last;
  };
  show(0);
  document.getElementById('w-next').onclick = () => (step === WELCOME.length - 1 ? done() : show(step + 1));
  document.getElementById('w-skip').onclick = done;
  view.querySelector('.dots').addEventListener('click', (e) => { if (e.target.dataset.i) show(Number(e.target.dataset.i)); });
  // swipe and arrow keys
  const stage = view.querySelector('.welcome');
  let x0 = null;
  stage.addEventListener('pointerdown', (e) => { x0 = e.clientX; });
  stage.addEventListener('pointerup', (e) => { if (x0 !== null && Math.abs(e.clientX - x0) > 50) show(step + (e.clientX < x0 ? 1 : -1)); x0 = null; });
  stage.addEventListener('keydown', (e) => { if (e.key === 'ArrowRight') show(step + 1); if (e.key === 'ArrowLeft') show(step - 1); });
}

// ---------- "what's next" banner on the explore page ----------
async function showNextUp() {
  const { data, error } = await sb.from('bookings')
    .select(`id,status,payment_status,start_date,end_date,renter_id,owner_id,items(${ITEM_T()}),renter:profiles!bookings_renter_id_fkey(display_name),owner:profiles!bookings_owner_id_fkey(display_name,verified_at)`)
    .or(`renter_id.eq.${me.id},owner_id.eq.${me.id}`).in('status', ['requested', 'confirmed', 'picked_up']);
  const box = document.getElementById('nextup');
  if (error || !box || !data?.length) return;
  const now = today();
  const cards = data.map((b) => {
    const owner = b.owner_id === me.id;
    const v = { item: esc(bookingTitle(b)), name: esc((owner ? b.renter : b.owner)?.display_name || t('ShareShelf user')), date: fmtDate(b.end_date), start: fmtDate(b.start_date) };
    const paid = ['authorized', 'captured'].includes(b.payment_status);
    if (b.status === 'requested') return owner ? [0, 'act', t('{name} wants to rent {item}', v), t(profile?.verified_at ? 'Confirm or decline' : 'Verify with Stripe to confirm'), b, 'lending']
      : [5, 'info', t(b.owner?.verified_at ? 'Waiting for {name} to reply' : '{name} is verifying to confirm', v), v.item, b, 'renting'];
    if (b.status === 'confirmed') {
      if (b.start_date > now) return [6, 'info', t('Pickup on {start}: {item}', v), t('Agree on the handover in the chat'), b, owner ? 'lending' : 'renting'];
      if (!paid) return owner ? [4, 'info', t('{name} pays for {item} today', v), t('The pickup check opens after the payment'), b, 'lending'] : [1, 'act', t('Pay for {item} today', v), t('Then do the pickup check with {name}', v), b, 'renting'];
      return [2, 'act', t('Pickup today: {item}', v), t('Do the pickup check together'), b, owner ? 'lending' : 'renting'];
    }
    if (b.end_date <= now) return [3, 'act', owner ? t('{item} comes back today', v) : t('Return {item} today', v), t('Do the return check together'), b, owner ? 'lending' : 'renting'];
    return [7, 'ok', owner ? t('{item} is with {name} until {date}', v) : t('{item} is with you until {date}', v), t('Chat'), b, owner ? 'lending' : 'renting'];
  }).sort((a, b) => a[0] - b[0]);
  const [, tone, title, sub, , side] = cards[0];
  box.innerHTML = `<a class="nextup ${tone}" href="#/rentals" data-side="${side}">
    <span class="nu-text"><b>${title}</b><small>${sub}${cards.length > 1 ? ` · ${t('{n} more', { n: cards.length - 1 })}` : ''}</small></span>
    <svg viewBox="0 0 24 24" aria-hidden="true"><path d="m9 6 6 6-6 6"/></svg></a>`;
  box.querySelector('a').addEventListener('click', (e) => { rentalsTab = e.currentTarget.dataset.side; });
}

// ---------- "looking for" requests ----------
async function showWanted() {
  const { data } = await sb.from('wanted').select(`id,title,district,needed_on,user_id,profiles(display_name),tr_title:tr->${getLang()}->>title`).eq('status', 'open').order('created_at', { ascending: false }).limit(10);
  const box = document.getElementById('wanted');
  if (!box) return;
  box.innerHTML = `<div class="spread"><h2>${t('Neighbours are looking for')}</h2><a class="link small" href="#/wanted/new">${t('Ask for an item')}</a></div>
    ${data?.length ? `<div class="wanted-row">${data.map((w) => `<div class="wanted-card"><div>
      <b${w.user_id !== me.id && w.tr_title ? ` title="${esc(w.title)}"` : ''}>${esc((w.user_id !== me.id && w.tr_title) || w.title)}</b>
      <span class="meta">${esc(w.profiles?.display_name || t('ShareShelf user'))}${w.district ? ' · ' + esc(t(w.district)) : ''}${w.needed_on ? ' · ' + fmtDate(w.needed_on) : ''}</span></div>
      ${w.user_id === me.id ? `<button class="link small" data-close-w="${w.id}">${t('Close request')}</button>` : `<a class="btn secondary" href="#/new?w=${w.id}">${t('I have one')}</a>`}
    </div>`).join('')}</div>` : `<p class="muted small">${t('Nobody is looking for anything right now. Need something that is not in the catalogue? Ask for it.')}</p>`}`;
  box.onclick = async (e) => {
    const id = e.target.dataset?.closeW; if (!id) return;
    const { error } = await sb.from('wanted').update({ status: 'closed' }).eq('id', id);
    if (error) fail(error); else { toast(t('Request closed.')); showWanted(); }
  };
}
async function renderWantedNew() {
  const q = homeFilter.q.trim();
  setView(`<a class="link" href="#/">${t('← Back')}</a>
    <h1>${t('Ask for an item')}</h1>
    <p class="muted">${t('Owners nearby see your request. When someone lists the item for you, we email you.')}</p>
    <form id="wf" class="card stack">
      <label class="field">${t('What do you need?')}<input id="wt" maxlength="80" required value="${esc(q)}" placeholder="${t('e.g. Ladder, 2 m')}"></label>
      <div class="grid2">
        <label class="field">${t('Category')}<select id="wc">${CATEGORIES.map((c) => `<option value="${esc(c)}">${esc(t(c))}</option>`).join('')}</select></label>
        <label class="field">${t('District')}<select id="wd">${DISTRICTS.map((d) => `<option value="${esc(d)}"${profile?.district === d ? ' selected' : ''}>${esc(t(d))}</option>`).join('')}</select></label>
      </div>
      <label class="field">${t('When do you need it? (optional)')}<input id="wn" type="date" min="${today()}"></label>
      <label class="field">${t('Note (optional)')}<textarea id="wx" maxlength="300" placeholder="${t('For one afternoon, I can pick it up myself.')}"></textarea></label>
      <button class="btn block" id="wgo">${t('Post request')}</button>
    </form>`);
  document.getElementById('wf').addEventListener('submit', async (e) => {
    e.preventDefault();
    const btn = document.getElementById('wgo'); busy(btn, true);
    const { error } = await sb.from('wanted').insert({
      user_id: me.id, title: document.getElementById('wt').value.trim(), category: document.getElementById('wc').value,
      district: document.getElementById('wd').value, needed_on: document.getElementById('wn').value || null,
      note: document.getElementById('wx').value.trim() || null,
    });
    if (error) { busy(btn, false); fail(error); return; }
    toast(t('Request posted. Owners nearby can see it now.'));
    location.hash = '#/';
  });
}

// ---------- pilot dashboard (team only) ----------
async function renderPilot() {
  setView(`<a class="link" href="#/me">${t('← Back')}</a><h1>${t('Pilot dashboard')}</h1><button class="btn secondary" style="align-self:flex-start" onclick="document.getElementById('team-items').scrollIntoView({behavior:'smooth'})">${t('All listings')} ↓</button><div id="weekly" class="stack"></div><div id="sources" class="stack"></div><div id="pilot" class="stack" aria-busy="true">${'<div class="card"><span class="skel line"></span></div>'.repeat(3)}</div><section id="team-items" class="stack" style="margin-top:20px"></section>`);
  mountWeekly(sb, document.getElementById('weekly'));
  mountSources(sb, document.getElementById('sources'));
  const { data: s, error } = await sb.rpc('pilot_stats');
  const box = document.getElementById('pilot'); if (!box) return;
  if (error) { box.innerHTML = `<p class="muted">${t(/TEAM_ONLY/.test(error.message) ? 'This page is for the ShareShelf team.' : 'Something went wrong. Please try again.')}</p>`; return; }
  box.removeAttribute('aria-busy');
  box.innerHTML = statsHtml(s);
  mountTeamItems(sb, document.getElementById('team-items'), toast);
}

// ---------- explore ----------
// Tips for new features, each shown until it is closed or used.
const seenTip = (id) => { try { return localStorage.getItem('ss-tip-' + id) === '1'; } catch { return true; } };
const markTip = (id) => { try { localStorage.setItem('ss-tip-' + id, '1'); } catch { /* private mode */ } };

// "Add to home screen" hint for phones that opened the app in the browser.
// Android/Chrome gives an install prompt we can trigger; iPhone needs the Share menu.
let installPrompt = null;
window.addEventListener('beforeinstallprompt', (e) => {
  e.preventDefault(); installPrompt = e;
  const tip = document.getElementById('tip-home');
  if (tip && !tip.querySelector('[data-install]')) tip.outerHTML = homeTipHtml();
  wireHomeTip();
});
window.addEventListener('appinstalled', () => { markTip('home'); document.getElementById('tip-home')?.remove(); });
const ua = navigator.userAgent;
const isIOS = /iPhone|iPad|iPod/.test(ua) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
const isAndroid = /Android/.test(ua);
const isInstalled = () => window.matchMedia?.('(display-mode: standalone)').matches || navigator.standalone === true;
const SHARE_ICON = '<svg class="ios-share" viewBox="0 0 24 24" aria-hidden="true"><path d="M12 3v12M8 7l4-4 4 4M6 11H5v10h14V11h-1"/></svg>';
function homeTipHtml() {
  const text = installPrompt
    ? t('Add ShareShelf to your home screen to open it like an app.')
    : isIOS
      ? t('Add ShareShelf to your home screen: tap Share {icon} and then “Add to Home Screen”.', { icon: SHARE_ICON })
      : t('Add ShareShelf to your home screen: open the browser menu ⋮ and choose “Add to Home screen” or “Install app”.');
  return `<p class="note tip" id="tip-home"><span>${text}</span>${installPrompt ? `<button class="btn small" data-install>${t('Add')}</button>` : ''}<button class="link" data-close aria-label="${t('Close')}">✕</button></p>`;
}
const showHomeTip = () => (isIOS || isAndroid || installPrompt) && !isInstalled() && !seenTip('home');
function wireHomeTip() {
  const tip = document.getElementById('tip-home');
  if (!tip) return;
  tip.querySelector('[data-close]')?.addEventListener('click', () => { markTip('home'); tip.remove(); });
  tip.querySelector('[data-install]')?.addEventListener('click', async () => {
    const p = installPrompt; if (!p) return;
    installPrompt = null; p.prompt();
    const { outcome } = await p.userChoice.catch(() => ({}));
    if (outcome === 'accepted') { markTip('home'); tip.remove(); }
  });
}
let homeFilter = { q: '', cat: 'All' };
async function renderHome() {
  setView(`
    <div id="nextup"></div>
    <div class="stack">
      <h1>${t('What do you need?')}</h1>
      <div class="search"><input id="q" type="search" placeholder="${t('Search drills, tents, cameras…')}" aria-label="${t('Search')}" value="${esc(homeFilter.q)}"></div>
      <div class="chips" id="cats"><button class="chip sort" id="near" aria-pressed="${!!myPos()}" title="${t('Nearest first')}"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 21s-7-6.2-7-11.5A7 7 0 0 1 19 9.5C19 14.8 12 21 12 21z"/><circle cx="12" cy="9.5" r="2.5"/></svg><span>${t('Nearby')}</span></button><span class="sep" aria-hidden="true"></span>${['All', ...CATEGORIES].map((c) => `<button class="chip" data-cat="${esc(c)}" aria-pressed="${c === homeFilter.cat}">${esc(t(c))}</button>`).join('')}</div>
      <p class="muted small" id="near-why" hidden></p>
      ${seenTip('near') || myPos() ? (showHomeTip() ? homeTipHtml() : '') : `<p class="note tip" id="tip-near"><span>${t('New: see how far each item is from you. Tap “Nearby”.')}</span><button class="link" aria-label="${t('Close')}">✕</button></p>`}
    </div>
    <div id="list" class="items" aria-busy="true">${'<div class="item-card skel-card" aria-hidden="true"><div class="thumb skel"></div><div class="body"><span class="skel line"></span><span class="skel line short"></span></div></div>'.repeat(4)}</div>
    <section id="wanted" class="stack"></section>`);
  showNextUp().catch((err) => console.warn("next up", err));
  showWanted().catch((err) => console.warn("wanted", err));
  const { data, error } = await sb.from('items')
    .select('id,title,category,price_per_day,district,area_lat,area_lng,photo_paths,owner_id,profiles(display_name,verified_at),tr_en:tr->en->>title,tr_et:tr->et->>title,tr_ru:tr->ru->>title')
    .eq('is_active', true).order('created_at', { ascending: false }).limit(200);
  if (error) throw error;
  document.getElementById('list')?.removeAttribute('aria-busy');
  const first = data.map((i) => i.photo_paths[0]).filter(Boolean);
  const urls = first.length ? await photoUrls('item-photos', first) : [];
  const urlOf = Object.fromEntries(first.map((p, i) => [p, urls[i]]));
  const draw = () => {
    const q = homeFilter.q.toLowerCase();
    const list = data.filter((i) => (homeFilter.cat === 'All' || i.category === homeFilter.cat) &&
      (!q || [i.title, i.tr_en, i.tr_et, i.tr_ru, i.category, t(i.category), i.district].join(' ').toLowerCase().includes(q)));
    const why = document.getElementById('near-why');
    if (why) {
      const placed = data.some((i) => i.owner_id !== me.id && distanceKm(i) != null);
      why.hidden = !myPos() || (placed && !farAway() && !fromHome());
      why.textContent = !myPos() ? '' : fromHome() ? t('Distances are counted from the centre of {d}. For exact ones, allow location for this site in your browser settings.', { d: t(profile?.district || '') }) : !placed ? t('Location is on. Distances will appear as soon as owners add a place to their items.') : t('You seem to be far from Tallinn, so the distances are large.');
    }
    if (myPos()) { // nearest first; items without a place stay at the end, newest first
      const km = new Map(list.map((i) => [i, distanceKm(i) ?? 1e9]));
      list.sort((a, b) => km.get(a) - km.get(b));
    }
    const el = document.getElementById('list');
    if (!el) return;
    if (!list.length) {
      el.outerHTML = `<div id="list" class="empty"><h3>${t(data.length ? 'Nothing matches yet' : 'No items listed yet')}</h3><p class="muted">${t('Tell neighbours what you need. Owners see your request and can list the item for you.')}</p><a class="btn" href="#/wanted/new">${t('Ask for an item')}</a></div>`;
      return;
    }
    el.outerHTML = `<div id="list" class="items">${list.map((i) => `
      <a class="item-card" href="#/item/${i.id}">
        <div class="thumb">${urlOf[i.photo_paths[0]] ? `<img src="${urlOf[i.photo_paths[0]]}" alt="" loading="lazy">` : esc(t(i.category))}</div>
        <div class="body"><span class="title">${esc((i.owner_id !== me.id && i['tr_' + getLang()]) || i.title)}</span><span class="price">${t('{price} / day', { price: eur(i.price_per_day) }).replace(/ \/ (.+)$/, ' <small>/ $1</small>')}</span><span class="meta">${esc(i.district)}${i.owner_id === me.id ? ' · ' + t('yours') : distanceText(i) ? ' · <span class="km">' + distanceText(i) + '</span>' : ''}${i.profiles?.verified_at ? ' · ✓' : ''}</span></div>
      </a>`).join('')}</div>`;
  };
  draw();
  const near = document.getElementById('near');
  if (!near) return; // left the page while loading
  const closeTip = () => { markTip('near'); document.getElementById('tip-near')?.remove(); };
  document.querySelector('#tip-near button')?.addEventListener('click', closeTip);
  wireHomeTip();
  const drawNear = () => { near.setAttribute('aria-pressed', String(!!myPos())); draw(); };
  restore(profile?.district).then((ok) => { if (ok && near.isConnected) drawNear(); });
  near.addEventListener('click', async () => {
    closeTip();
    if (myPos()) { turnOff(); drawNear(); return; }
    near.disabled = true; near.querySelector('span').textContent = t('Finding you…');
    try { await turnOn(); } catch (err) {
      // No location from the phone: fall back to the home district from the profile.
      if (useDistrict(profile?.district)) toast(t('Distances are from your home district, {d}.', { d: t(profile.district) }));
      else toast(t('No access to your location. Set your home district in Profile to see distances.'), true);
      console.warn('locate', err?.code, locateError(err));
    }
    near.disabled = false; near.querySelector('span').textContent = t('Nearby');
    if (near.isConnected) drawNear();
  });
  document.getElementById('q').addEventListener('input', (e) => { homeFilter.q = e.target.value; draw(); });
  document.getElementById('cats').addEventListener('click', (e) => {
    const c = e.target.dataset?.cat; if (!c) return;
    homeFilter.cat = c;
    document.querySelectorAll('#cats .chip[data-cat]').forEach((b) => b.setAttribute('aria-pressed', b.dataset.cat === c));
    draw();
  });
}

// ---------- booking calendar ----------
// A month grid: tap a start day, then an end day. Past days and booked days can't be picked.
const isoAdd = (iso, n) => { const d = new Date(iso + 'T00:00:00Z'); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };
function mountCalendar(box, hint, from, to, busyDates, onChange) {
  const first = today();
  const last = isoAdd(first, 180);
  const isBusy = (d) => busyDates.some((r) => d >= r.start_date && d <= r.end_date);
  const free = (d) => d >= first && d <= last && !isBusy(d);
  let start = first;
  while (!free(start) && start < last) start = isoAdd(start, 1);
  let end = start, picking = false; // picking: start chosen, waiting for the end day
  let view = start.slice(0, 7);
  const monthName = (ym) => { const m = new Date(ym + '-01T00:00:00').toLocaleDateString(locale(), { month: 'long', year: 'numeric' }); return m.charAt(0).toUpperCase() + m.slice(1); };
  const weekdays = [...Array(7)].map((_, i) => new Date(Date.UTC(2024, 0, 1 + i)).toLocaleDateString(locale(), { weekday: 'short', timeZone: 'UTC' }));
  const shiftMonth = (ym, n) => { const d = new Date(ym + '-01T00:00:00Z'); d.setUTCMonth(d.getUTCMonth() + n); return d.toISOString().slice(0, 7); };
  const draw = () => {
    const firstDay = view + '-01';
    const lead = (new Date(firstDay + 'T00:00:00Z').getUTCDay() + 6) % 7; // Monday first
    const days = new Date(Date.UTC(+view.slice(0, 4), +view.slice(5, 7), 0)).getUTCDate();
    const cells = [...Array(lead)].map(() => '<span></span>');
    for (let i = 0; i < days; i++) {
      const d = isoAdd(firstDay, i), busy = isBusy(d), past = d < first || d > last;
      const cls = [d >= start && d <= end ? 'in' : '', d === start ? 'start' : '', d === end ? 'end' : '', busy ? 'busy' : '', d === first ? 'today' : ''].filter(Boolean).join(' ');
      cells.push(`<button type="button" class="${cls}" data-d="${d}" ${past || busy ? 'disabled' : ''} aria-pressed="${d >= start && d <= end}" aria-label="${fmtDate(d)}${busy ? ', ' + t('booked') : ''}">${i + 1}</button>`);
    }
    box.innerHTML = `<div class="cal-head"><b>${monthName(view)}</b><span><button type="button" data-m="-1" aria-label="${t('Previous month')}" ${view <= first.slice(0, 7) ? 'disabled' : ''}>‹</button><button type="button" data-m="1" aria-label="${t('Next month')}" ${view >= last.slice(0, 7) ? 'disabled' : ''}>›</button></span></div>
      <div class="cal-grid" role="group" aria-label="${monthName(view)}">${weekdays.map((w) => `<span class="wd">${w}</span>`).join('')}${cells.join('')}</div>`;
    hint.textContent = picking ? t('Now tap the return day, or the same day again for a one-day rental.')
      : (start === end ? fmtDate(start) : `${fmtDate(start)} – ${fmtDate(end)}`) + (busyDates.length ? ' · ' + t('Crossed-out days are already booked.') : '');
  };
  box.addEventListener('click', (e) => {
    const m = e.target.closest('[data-m]');
    if (m) { view = shiftMonth(view, +m.dataset.m); draw(); return; }
    const b = e.target.closest('[data-d]');
    if (!b || b.disabled) return;
    const d = b.dataset.d;
    if (!picking || d < start) { start = end = d; picking = true; }
    else {
      // The range can't jump over a booked day: start again from the tapped day instead.
      let ok = true; for (let x = start; x <= d; x = isoAdd(x, 1)) if (isBusy(x)) { ok = false; break; }
      if (ok) { end = d; picking = false; } else { start = end = d; }
    }
    from.value = start; to.value = end;
    draw(); onChange();
  });
  from.value = start; to.value = end;
  draw(); onChange();
}

// ---------- item page and booking ----------
async function renderItem(id) {
  setView(`<p class="muted center pad">${t('Loading…')}</p>`);
  const { data: it, error } = await sb.from('items').select('*, profiles(display_name,verified_at)').eq('id', id).maybeSingle();
  if (error) throw error;
  if (!it) { setView(`<div class="empty"><h3>${t('This item is no longer available')}</h3><a class="btn" href="#/">${t('Back to explore')}</a></div>`); return; }
  const [urls, rev, busyRes] = await Promise.all([
    it.photo_paths.length ? photoUrls('item-photos', it.photo_paths) : [],
    sb.from('reviews').select('rating').eq('reviewee_id', it.owner_id),
    sb.rpc('item_busy_dates', { p_item: it.id }),
  ]);
  // Removed by the team? Then show the owner why.
  const removal = it.archived && it.owner_id === me.id
    ? (await sb.from('item_removals').select('reason_code,reason').eq('item_id', it.id).order('created_at', { ascending: false }).limit(1).maybeSingle()).data : null;
  const busyDates = busyRes.data || [];
  const range = (r) => r.start_date === r.end_date ? fmtDate(r.start_date) : `${fmtDate(r.start_date)} – ${fmtDate(r.end_date)}`;
  const ratings = rev.data || [];
  const avg = ratings.length ? (ratings.reduce((s, r) => s + r.rating, 0) / ratings.length).toFixed(1) : null;
  const mine = it.owner_id === me.id;
  const ownerName = it.profiles?.display_name || t('ShareShelf user');
  const trd = trOf(it), canTranslate = !mine && !!it.tr?.[getLang()];
  if (!mine) restore(profile?.district).then(() => { const el = document.getElementById('dist-km'); if (el && location.hash.includes(it.id) && distanceText(it)) el.textContent = ' · ' + distanceText(it); });
  setView(`
    <a class="link" href="#/">${t('← Back')}</a>
    ${urls.length ? `<div class="gallery">${urls.map((u, i) => `<img src="${u}" alt="${esc(it.title)}, photo ${i + 1}">`).join('')}</div>` : `<div class="thumb" style="border-radius:16px">${esc(t(it.category))}</div>`}
    <div class="stack" style="gap:8px">
      <span class="meta">${esc(t(it.category))} · ${esc(it.district)}</span>
      <h1 id="it-title">${esc(trd?.title || it.title)}</h1>
      ${canTranslate ? `<p class="meta tr-note"><span id="tr-state">${t(trd ? 'Translated automatically' : 'Original text')}</span> · <button class="link" id="tr-toggle">${t(trd ? 'Show original' : 'Show translation')}</button></p>` : ''}
      <p class="big-price">${eur(it.price_per_day)} <span>${t('per day')}</span></p>
    </div>
    <button class="btn secondary" id="share-item" style="align-self:flex-start">${t('Share this item')}</button>
    <div class="card owner"><span class="avatar" aria-hidden="true">${esc(initials(ownerName))}</span><div><b>${esc(ownerName)}</b>${verifiedBadge(it.profiles)}<span class="meta">${t('Owner')} · ${avg ? `★ ${avg} (${ratings.length})` : t('no ratings yet')}</span></div></div>
    ${it.description ? `<p id="it-desc" style="white-space:pre-wrap">${esc(trd?.description || it.description)}</p>` : ''}
    <div class="facts">
      <div class="fact"><span>${t('deposit')}</span><b>${eur(it.deposit)}</b></div>
      <div class="fact"><span>${t('item value')}</span><b>${eur(it.item_value)}</b></div>
      <div class="fact"><span>${esc(it.district)}<span id="dist-km">${!mine && distanceText(it) ? ' · ' + distanceText(it) : ''}</span></span></div>
    </div>
    ${mine ? `<div class="card stack">
      <p>${removal ? esc(t('The ShareShelf team removed this item. Reason: {reason}', { reason: reasonText(removal) })) : t(it.archived ? 'You removed this item from the catalogue. It stays here for your past rentals.' : it.is_active ? 'This is your item. It is visible in the catalogue.' : 'This is your item. It is hidden from the catalogue right now.')}</p>
      ${it.is_active && !it.archived ? `<p class="muted small">${t('A listing hides after 30 days without changes. Days left: {n}. A week before that, you can extend it in your profile.', { n: daysLeft(it) })}</p>` : ''}
      ${it.archived ? '' : `<div class="row"><a class="btn" href="#/edit/${it.id}">${t('Edit listing')}</a><button class="btn secondary" id="own-toggle">${t(it.is_active ? 'Hide' : 'Show again')}</button><button class="btn danger" id="own-delete">${t('Delete')}</button></div>`}
    </div>` : `
    <form id="book" class="card stack">
      <h2>${t('Book it')}</h2>
      ${it.profiles?.verified_at ? '' : `<p class="note">${t('This owner is new and has not verified with Stripe yet. Send a request: they verify to confirm it, and you see each step in Rentals. Nothing is charged before that.')}</p>`}
      <input id="from" type="hidden" value="${today()}"><input id="to" type="hidden" value="${today()}">
      <div class="cal" id="cal"></div>
      <p class="muted small" id="cal-hint"></p>
      <div class="total" id="sum"></div>
      <label class="field">${t('Message to the owner')}<textarea id="msg" maxlength="500" placeholder="${t('When would you like to pick it up? How can the owner reach you, for example Telegram @name?')}" required></textarea><small>${t('The owner sees this after you send the request.')}</small></label>
      <label class="check"><input type="checkbox" id="agree" required><span>${t('I agree to the <a href="../agreement.html" target="_blank">rental agreement</a>.')}</span></label>
      <button class="btn block" id="send">${t('Send booking request')}</button>
      <p class="muted small">${t('Nothing is charged now. After the owner confirms, you pay by card in the app on the pickup day. The deposit is only held on your card and released after the return check.')} <a href="../terms.html" target="_blank">${t('Terms')}</a></p>
    </form>`}`);
  document.getElementById('tr-toggle')?.addEventListener('click', (e) => {
    if (showOriginal.has(it.id)) showOriginal.delete(it.id); else showOriginal.add(it.id);
    const x = trOf(it);
    document.getElementById('it-title').textContent = x?.title || it.title;
    const d = document.getElementById('it-desc'); if (d) d.textContent = x?.description || it.description;
    document.getElementById('tr-state').textContent = t(x ? 'Translated automatically' : 'Original text');
    e.target.textContent = t(x ? 'Show original' : 'Show translation');
  });
  document.getElementById('share-item').onclick = () => shareLink(inviteUrl(`#/item/${it.id}`), `${it.title}, ${t('{price} / day', { price: eur(it.price_per_day) })}. ShareShelf, Tallinn`);
  if (mine) {
    document.getElementById('own-toggle')?.addEventListener('click', () => toggleItem(it, () => renderItem(id)));
    document.getElementById('own-delete')?.addEventListener('click', (e) => removeItem(it, e.currentTarget, () => { location.hash = '#/me'; }));
    return;
  }
  const from = document.getElementById('from'), to = document.getElementById('to');
  const sum = () => {
    if (to.value < from.value) to.value = from.value;
    to.min = from.value;
    const d = daysBetween(from.value, to.value);
    const rent = d * it.price_per_day, fee = Math.round(rent * FEE_RATE * 100) / 100;
    const clash = busyDates.find((r) => from.value <= r.end_date && to.value >= r.start_date);
    document.getElementById('sum').innerHTML = clash
      ? `<span style="color:var(--danger);font-weight:700">${t('{dates} is already booked. Pick other dates.', { dates: range(clash) })}</span>`
      : d > MAX_DAYS
      ? `<span style="color:var(--coral);font-weight:700">${t('During the pilot, rentals are up to {n} days.', { n: MAX_DAYS })}</span>`
      : `<div class="spread"><span>${d > 1 ? t('{d} days × {price}', { d, price: eur(it.price_per_day) }) : t('1 day × {price}', { price: eur(it.price_per_day) })}</span><span>${eur(rent)}</span></div>
         <div class="spread muted small"><span>${t('Service fee')}</span><span>${eur(fee)}</span></div>
         <div class="spread"><span>${t('You pay')}</span><b>${eur(rent + fee)}</b></div>
         <div class="spread muted small"><span>${t('Deposit, held on your card and released after the return check')}</span><span>${eur(it.deposit)}</span></div>`;
    document.getElementById('send').disabled = d > MAX_DAYS || !!clash;
  };
  mountCalendar(document.getElementById('cal'), document.getElementById('cal-hint'), from, to, busyDates, sum);
  document.getElementById('book').addEventListener('submit', async (e) => {
    e.preventDefault();
    const btn = document.getElementById('send');
    busy(btn, true, t('Sending…'));
    try {
      const { data: created, error: err } = await sb.from('bookings').insert({
        item_id: it.id, renter_id: me.id, start_date: from.value, end_date: to.value,
        renter_message: document.getElementById('msg').value.trim(),
      }).select('id').single();
      if (err) throw err;
      notify('booking', created.id);
      toast(t('Request sent. The owner will confirm it.'));
      location.hash = '#/rentals';
    } catch (err) { fail(err); busy(btn, false); }
  });
}

// ---------- list an item ----------
async function renderNew(editId = null) {
  const files = [];
  let it = null, keep = [];
  if (editId) {
    const { data, error } = await sb.from('items').select('*').eq('id', editId).maybeSingle();
    if (error) throw error;
    if (!data || data.owner_id !== me.id || data.archived) { location.hash = '#/me'; return; }
    it = data; keep = [...it.photo_paths];
  }
  setView(`
    ${it ? `<a class="link" href="#/item/${it.id}">${t('← Back to the listing')}</a>` : ''}
    <h1>${t(it ? 'Edit listing' : 'List an item')}</h1>
    ${!it && !profile?.verified_at ? `<p class="note">${t('No verification needed to list. When someone sends a request, you verify once with Stripe (about 5 minutes) and then confirm it.')}</p>` : ''}
    <form id="new" class="stack">
      <div class="card stack">${it ? '<div class="previews" id="keep-previews"></div>' : ''}${photoPicker('ph', t(it ? 'Add more photos' : 'Photos'))}</div>
      <div class="card stack">
        <label class="field">${t('Title')}<input id="title" maxlength="80" required placeholder="${t('e.g. Cordless drill with bits')}"></label>
        <div class="grid2">
          <label class="field">${t('Category')}<select id="cat" required>${CATEGORIES.map((c) => `<option value="${esc(c)}">${esc(t(c))}</option>`).join('')}</select></label>
          <label class="field">${t('District')}<select id="dist" required>${DISTRICTS.map((d) => `<option value="${esc(d)}"${profile?.district === d ? ' selected' : ''}>${esc(t(d))}</option>`).join('')}</select></label>
        </div>
        <div class="stack" style="gap:6px" id="area"></div>
        <label class="field">${t('Description')}<textarea id="desc" maxlength="1000" placeholder="${t("What's included, condition, anything the renter should know.")}"></textarea></label>
        <p class="meta">${t('Write in any language. People who use the app in another language see an automatic translation.')}</p>
      </div>
      <div class="card stack">
        <div class="grid2">
          <label class="field">${t('Price per day (€)')}<input id="price" type="number" inputmode="decimal" min="1" max="200" step="0.5" required></label>
          <label class="field">${t('Deposit (€)')}<input id="dep" type="number" inputmode="decimal" min="0" max="500" step="1" required></label>
        </div>
        <label class="field">${t('Item value (€)')}<input id="val" type="number" inputmode="decimal" min="1" max="500" step="1" required><small>${t('During the pilot, items are capped at €500.')}</small></label>
        <p class="muted small" id="tip">${t("Tip: a deposit of about 20–30% of the item's value is common.")}</p>
      </div>
      <button class="btn block" id="save">${t(it ? 'Save changes' : 'Publish listing')}</button>
    </form>`);
  bindPhotoPicker('ph', files);
  let area = it?.area_lat != null ? { lat: it.area_lat, lng: it.area_lng } : null;
  const drawArea = () => {
    const box = document.getElementById('area'); if (!box) return;
    box.innerHTML = `<b class="small">${t('How far is it?')}</b>
      <p class="muted small">${t('Neighbours will see roughly how far your item is. Tap when you are where the item is. We keep only an approximate spot (about 500 m), never your address.')}</p>
      <div class="row">${area ? `<span class="small">✓ ${t('Place added')}</span><button type="button" class="link" data-area="set">${t('Update')}</button><button type="button" class="link danger-link" data-area="clear">${t('Remove')}</button>`
        : `<button type="button" class="btn secondary" data-area="set">${t('Add my location')}</button>`}</div>`;
  };
  drawArea();
  document.getElementById('area').addEventListener('click', async (e) => {
    const btn = e.target.closest('[data-area]'); if (!btn) return;
    if (btn.dataset.area === 'clear') { area = null; drawArea(); return; }
    btn.disabled = true; btn.textContent = t('Finding you…');
    try {
      const p = await locate();
      if (inTallinn(p)) area = coarse(p); else toast(t('This place is outside the Tallinn area.'), true);
    } catch (err) { toast(locateError(err), true); }
    drawArea();
  });
  const wantedId = !it ? new URLSearchParams(location.hash.split('?')[1] || '').get('w') : null;
  if (wantedId) {
    const { data: w } = await sb.from('wanted').select('*').eq('id', wantedId).maybeSingle();
    if (w) {
      const wt = w.tr?.[getLang()]?.title || w.title;   // in the owner's language when translated
      document.getElementById('title').value = wt;
      if (w.category) document.getElementById('cat').value = w.category;
      if (w.district) document.getElementById('dist').value = w.district;
      document.querySelector('#new').insertAdjacentHTML('afterbegin', `<p class="note">${t('Listing for a request: “{title}”. We will let them know when you publish.', { title: esc(wt) })}</p>`);
    }
  }
  if (it) {
    const f = (id, v) => { document.getElementById(id).value = v ?? ''; };
    f('title', it.title); f('cat', it.category); f('dist', it.district); f('desc', it.description);
    f('price', it.price_per_day); f('dep', it.deposit); f('val', it.item_value);
    const box = document.getElementById('keep-previews');
    const drawKeep = async () => {
      const urls = keep.length ? await photoUrls('item-photos', keep) : [];
      box.innerHTML = keep.map((p, i) => `<div class="preview"><img src="${urls[i] || ''}" alt="${t('Photo {n}', { n: i + 1 })}"><button type="button" data-keep="${i}" aria-label="${t('Remove photo {n}', { n: i + 1 })}">×</button></div>`).join('');
    };
    box.addEventListener('click', (e) => { const i = e.target.dataset?.keep; if (i !== undefined) { keep.splice(Number(i), 1); drawKeep(); } });
    drawKeep();
  }
  document.getElementById('val').addEventListener('input', (e) => {
    const v = Number(e.target.value);
    document.getElementById('tip').textContent = v > 500 ? t('Pilot items are capped at €500.') : v ? t('Suggested deposit: about {sum}.', { sum: eur(Math.round(v * 0.25)) }) : t("Tip: a deposit of about 20–30% of the item's value is common.");
  });
  document.getElementById('new').addEventListener('submit', async (e) => {
    e.preventDefault();
    if (!files.length && !keep.length) { toast(t('Add at least one photo so renters can see the item.'), true); return; }
    if (files.length + keep.length > MAX_PHOTOS) { toast(t('A listing can have up to {n} photos. Remove some first.', { n: MAX_PHOTOS }), true); return; }
    const btn = document.getElementById('save');
    busy(btn, true, t(files.length ? 'Uploading photos…' : 'Saving…'));
    try {
      const id = it ? it.id : crypto.randomUUID();
      const added = files.length ? await uploadPhotos('item-photos', `${me.id}/${id}`, files) : [];
      busy(btn, true, t(it ? 'Saving…' : 'Publishing…'));
      const fields = {
        photo_paths: keep.concat(added),
        title: document.getElementById('title').value.trim(),
        category: document.getElementById('cat').value,
        district: document.getElementById('dist').value,
        area_lat: area?.lat ?? null, area_lng: area?.lng ?? null,
        description: document.getElementById('desc').value.trim() || null,
        price_per_day: Number(document.getElementById('price').value),
        deposit: Number(document.getElementById('dep').value),
        item_value: Number(document.getElementById('val').value),
      };
      const { error } = it
        ? await sb.from('items').update(fields).eq('id', id)
        : await sb.from('items').insert({ id, owner_id: me.id, ...fields });
      if (error) throw error;
      if (it) {
        const dropped = it.photo_paths.filter((p) => !keep.includes(p));
        if (dropped.length) await sb.storage.from('item-photos').remove(dropped);
      }
      if (wantedId) {
        const { error: we } = await sb.rpc('answer_wanted', { p_wanted: wantedId, p_item: id });
        if (!we) notify('wanted', wantedId);
      }
      toast(t(it ? 'Changes saved. Existing bookings keep their price.' : 'Your item is live.'));
      location.hash = '#/item/' + id;
    } catch (err) { fail(err); busy(btn, false); }
  });
}

// ---------- rentals ----------
let rentalsTab = 'renting';
async function renderRentals() {
  setView(`
    <h1>${t('Rentals')}</h1>
    <div class="segmented" role="group" aria-label="Show">
      <button type="button" data-t="renting" aria-pressed="${rentalsTab === 'renting'}">${t("I'm renting")}</button>
      <button type="button" data-t="lending" aria-pressed="${rentalsTab === 'lending'}">${t('My items')}</button>
    </div>
    <div id="blist" class="stack" aria-busy="true">${'<div class="card skel-booking" aria-hidden="true"><span class="skel line"></span><div class="row"><span class="skel sq"></span><span class="skel line"></span></div></div>'.repeat(2)}</div>`);
  view.querySelector('.segmented').addEventListener('click', (e) => {
    const k = e.target.dataset?.t; if (k && k !== rentalsTab) { rentalsTab = k; renderRentals(); }
  });
  await refreshUnread();
  const col = rentalsTab === 'renting' ? 'renter_id' : 'owner_id';
  const { data, error } = await sb.from('bookings')
    .select(`*, items(${ITEM_T()},photo_paths), renter:profiles!bookings_renter_id_fkey(display_name), owner:profiles!bookings_owner_id_fkey(display_name,verified_at), payouts(status,amount)`)
    .eq(col, me.id).order('created_at', { ascending: false });
  if (error) throw error;
  const box = document.getElementById('blist');
  if (!box) return; // the user moved to another page meanwhile
  if (!data.length) {
    box.innerHTML = rentalsTab === 'renting'
      ? `<div class="empty"><h3>${t('No rentals yet')}</h3><p class="muted">${t('Find something nearby and send a booking request.')}</p><a class="btn" href="#/">${t('Explore items')}</a></div>`
      : `<div class="empty"><h3>${t('No requests for your items yet')}</h3><p class="muted">${t('Requests from renters appear here.')}</p><a class="btn" href="#/new">${t('List an item')}</a></div>`;
    return;
  }
  const { data: myReviews } = await sb.from('reviews').select('booking_id').eq('reviewer_id', me.id);
  const reviewed = new Set((myReviews || []).map((r) => r.booking_id));
  const first = data.map((b) => b.items?.photo_paths?.[0]).filter(Boolean);
  const urls = first.length ? await photoUrls('item-photos', first) : [];
  const urlOf = Object.fromEntries(first.map((p, i) => [p, urls[i]]));
  box.innerHTML = data.map((b) => bookingCard(b, urlOf, reviewed)).join('');
  box.removeAttribute('aria-busy');
  stampAdvanced(box);
  box.addEventListener('click', onBookingAction);
  box.addEventListener('submit', onBookingAction);
}
function bookingCard(b, urlOf, reviewed) {
  const owner = b.owner_id === me.id;
  const other = owner ? b.renter?.display_name : b.owner?.display_name;
  const img = urlOf[b.items?.photo_paths?.[0]];
  let actions = '';
  const paid = b.payment_status === 'authorized';
  const payOpen = b.start_date <= today();
  const closesOn = fmtDate(new Date(new Date(b.created_at).getTime() + 3 * 86400000).toISOString().slice(0, 10));
  const ownerUnverified = owner ? !profile?.verified_at : !b.owner?.verified_at;
  if (owner && b.status === 'requested' && ownerUnverified) {
    actions = `<div class="stack"><p class="note">${t('To confirm this request, verify your identity with Stripe once. It takes about 5 minutes. The request waits until {date}', { date: closesOn })}</p>
      <div class="row"><button class="btn" data-act="verify">${t('Verify and confirm')}</button><button class="btn danger" type="button" data-act="decline" data-id="${b.id}">${t('Decline')}</button></div></div>`;
  } else if (owner && b.status === 'requested') {
    actions = `<form class="stack" data-act="confirm" data-id="${b.id}">
      <label class="field">${t('Reply to {name}', { name: esc(other || t('the renter')) })}<textarea name="note" maxlength="500" required placeholder="${t('Where and when to meet, and how to reach you.')}"></textarea></label>
      <p class="muted small">${t('By confirming, you accept the <a href="../agreement.html" target="_blank">rental agreement</a>.')}</p>
      <div class="row"><button class="btn">${t('Confirm')}</button><button class="btn danger" type="button" data-act="decline" data-id="${b.id}">${t('Decline')}</button></div></form>`;
  } else if (!owner && (b.status === 'requested' || b.status === 'confirmed')) {
    const step = b.status !== 'confirmed' ? ''
      : paid ? `<a class="btn" href="#/handover/${b.id}/pickup">${t('Pickup check')}</a>`
      : payOpen ? `<button class="btn" data-act="pay" data-id="${b.id}">${t('Pay {sum}', { sum: eur(Number(b.total) + Number(b.service_fee)) })}</button>`
      : '';
    actions = `<div class="row">${step}<button class="btn danger" data-act="cancel" data-id="${b.id}">${t('Cancel request')}</button></div>`;
  } else if (owner && b.status === 'confirmed') {
    actions = paid ? `<a class="btn" href="#/handover/${b.id}/pickup">${t('Pickup check')}</a>` : '';
  } else if (owner && b.status === 'picked_up') {
    actions = `<a class="btn" href="#/handover/${b.id}/return">${t('Return check')}</a>`;
  } else if (b.status === 'completed' && !reviewed.has(b.id)) {
    actions = `<a class="btn secondary" href="#/review/${b.id}">${t('Rate {name}', { name: esc(other || '') })}</a>`;
  }
  const notes = [
    b.renter_message ? `<div class="note"><b>${owner ? t('{name} wrote:', { name: esc(b.renter?.display_name || t('Renter')) }) : t('You wrote:')}</b>\n${esc(b.renter_message)}</div>` : '',
    b.owner_note ? `<div class="note"><b>${owner ? t('You replied:') : t('{name} replied:', { name: esc(b.owner?.display_name || t('Owner')) })}</b>\n${esc(b.owner_note)}</div>` : '',
  ].join('');
  let hint = !owner && b.status === 'requested' && ownerUnverified ? `<p class="muted small">${t('The owner is verifying their identity with Stripe. Then they can confirm your request. If they do not finish by {date}, the request closes and nothing is charged.', { date: closesOn })}</p>` : '';
  if (b.closed_reason === 'owner_not_verified') hint += `<p class="muted small">${t(owner ? 'Closed: you did not verify in time.' : 'Closed: the owner did not verify in time. Nothing was charged.')}</p>`;
  hint += !owner && b.status === 'picked_up' ? `<p class="muted small">${t('When you return the item, the owner checks it in the app and closes the rental. Then the rent is charged and the deposit hold is released.')}</p>` : '';
  if (b.status === 'confirmed' && !paid) {
    hint += !owner
      ? `<p class="muted small">${payOpen ? t('Pay by card before the pickup check. {sum} deposit is only held on your card.', { sum: eur(b.deposit) }) : t('Payment opens on the pickup day, {date}.', { date: fmtDate(b.start_date) })}</p>`
      : `<p class="muted small">${payOpen ? t('The pickup check opens when {name} has paid in the app.', { name: esc(other || t('the renter')) }) : t('The pickup check opens when {name} has paid in the app (from {date}).', { name: esc(other || t('the renter')), date: fmtDate(b.start_date) })}</p>`;
  }
  if (b.payment_status === 'captured') {
    hint += `<p class="muted small">${Number(b.damage_charge) ? t('Charged {sum}, including {damage} from the deposit for damage. The rest of the hold was released.', { sum: eur(b.captured_amount), damage: eur(b.damage_charge) }) : t('Charged {sum}. The rest of the hold was released.', { sum: eur(b.captured_amount) })}</p>`;
    const po = Array.isArray(b.payouts) ? b.payouts[0] : b.payouts;
    if (owner && po) {
      hint += po.status === 'sent'
        ? `<p class="muted small">${t('Your share, {sum}, is on its way to your bank account. Stripe sends it automatically: the first payout can take up to 2 weeks, later ones usually a few days.', { sum: eur(po.amount) })}</p>`
        : po.status === 'failed'
          ? `<p class="muted small">${t('Your share, {sum}, could not be sent yet. We try again when you open your Profile. If it does not arrive, write to support@shareshelf.ee.', { sum: eur(po.amount) })}</p>`
          : `<p class="muted small">${t('Your share, {sum}, is waiting for you. <a href="#/me">Set up payouts</a> to receive it.', { sum: eur(po.amount) })}</p>`;
    }
  }
  const n = unreadByBooking[b.id] || 0;
  const agreeLink = b.status === 'declined' ? '' : `<a class="btn secondary" href="#/agreement/${b.id}">${t('Agreement')}</a>`;
  const chatBtn = ['declined', 'cancelled'].includes(b.status) ? '' : `<a class="btn secondary" href="#/chat/${b.id}">${t('Chat')}${n ? ` <span class="badge">${n}</span>` : ''}</a>`;
  return `<article class="card booking" data-id="${b.id}" data-step="${['declined', 'cancelled'].includes(b.status) ? -1 : stepOf(b)}">
    ${progressTrack(b)}
    <div class="head">
      <div class="thumb">${img ? `<img src="${img}" alt="">` : ''}</div>
      <div class="stack" style="gap:2px;min-width:0">
        <b>${esc(bookingTitle(b))}</b>
        <span class="meta">${fmtDate(b.start_date)} – ${fmtDate(b.end_date)} · ${eur(b.total)}${owner ? '' : ` + ${eur(b.service_fee)} ${t('fee')}`} · ${t('deposit')} ${eur(b.deposit)}</span>
        <span class="meta">${t(owner ? 'Renter' : 'Owner')}: ${esc(other || t('ShareShelf user'))}</span>
      </div>
    </div>
    <div class="row">${['declined', 'cancelled'].includes(b.status) ? `<span class="status ${b.status}">${t(STATUS_TEXT[b.status])}</span>` : ''}${PAY_TEXT[b.payment_status] ? `<span class="status pay-${b.payment_status}">${t(PAY_TEXT[b.payment_status])}</span>` : ''}</div>
    ${notes}${hint}<div class="row">${chatBtn}${agreeLink}${actions}</div>
  </article>`;
}
// Where a rental is: the same five steps as the walkthrough.
const STEPS = ['Requested', 'Confirmed', 'Paid', 'In use', 'Returned'];
const stepOf = (b) => b.status === 'requested' ? 0 : b.status === 'confirmed' ? (['authorized', 'captured'].includes(b.payment_status) ? 2 : 1)
  : b.status === 'picked_up' ? 3 : 4;
// Stamp a booking whose step moved on since this device last showed it, and grow its bar.
function stampAdvanced(box) {
  let seen = {};
  try { seen = JSON.parse(localStorage.getItem('ss-steps') || '{}'); } catch { /* keep empty */ }
  box.querySelectorAll('article.booking[data-id]').forEach((card) => {
    const id = card.dataset.id, step = Number(card.dataset.step);
    if (step < 0) return;
    if (seen[id] !== undefined && step > seen[id]) {
      card.querySelector('.track li.now, .track li:last-child')?.classList.add('fresh');
      card.insertAdjacentHTML('beforeend', `<i class="stamp" aria-hidden="true">${esc(t(STEPS[step]))}</i>`);
    }
    seen[id] = step;
  });
  try { localStorage.setItem('ss-steps', JSON.stringify(seen)); } catch { /* private mode */ }
}
function progressTrack(b) {
  if (['declined', 'cancelled'].includes(b.status)) return '';
  const i = stepOf(b);
  const label = b.status === 'requested' && !b.owner?.verified_at && b.owner_id !== me.id ? 'Owner is verifying'
    : b.status === 'requested' && b.owner_id === me.id && !profile?.verified_at ? 'Verify to confirm' : STEPS[i];
  return `<div class="track" role="img" aria-label="${t('Step {n} of {total}', { n: i + 1, total: STEPS.length })}: ${t(label)}">
    <ol>${STEPS.map((_, k) => `<li class="${k < i || b.status === 'completed' ? 'done' : k === i ? 'now' : ''}"></li>`).join('')}</ol>
    <span><b>${t(label)}</b> · ${t('step {n} of {total}', { n: i + 1, total: STEPS.length })}</span>
  </div>`;
}
async function onBookingAction(e) {
  const el = e.target.closest('[data-act]');
  if (!el) return;
  const act = el.dataset.act, id = el.dataset.id;
  if (e.type === 'click' && act === 'confirm') return; // the confirm form submits
  if (act === 'verify') { try { sessionStorage.setItem('ss-after-verify', 'rentals'); } catch { /* private mode */ } return startPayouts(el); }
  if (e.type === 'submit') e.preventDefault();
  if (act === 'pay') {
    busy(el, true, t('Opening payment…'));
    try {
      const { url } = await pay('checkout', id, { return_url: location.origin + location.pathname, locale: getLang() });
      location.href = url;
    } catch (err) { fail(err); busy(el, false); }
    return;
  }
  const patch = act === 'confirm'
    ? { status: 'confirmed', owner_note: el.querySelector('textarea').value.trim() }
    : act === 'decline' ? { status: 'declined' } : act === 'cancel' ? { status: 'cancelled' } : null;
  if (!patch) return;
  const { error } = await sb.from('bookings').update(patch).eq('id', id);
  if (error) { fail(error); return; }
  if (act !== 'cancel') notify('booking', id);
  else pay('settle', id).catch((err) => console.warn('release hold', err));
  toast(t({ confirm: 'Booking confirmed.', decline: 'Request declined.', cancel: 'Request cancelled.' }[act]));
  renderRentals();
}

// Stripe sends the renter back here after paying. The webhook also records the payment;
// this check makes the result visible right away.
async function renderPaid(id) {
  setView(`<p class="muted center pad">${t('Checking the payment…')}</p>`);
  let status = null;
  for (let i = 0; i < 5 && status !== 'authorized' && status !== 'captured'; i++) {
    try { status = (await pay('sync', id)).payment_status; } catch (err) { console.warn('sync', err); }
    if (status !== 'authorized') await new Promise((r) => setTimeout(r, 1500));
  }
  if (status === 'authorized' || status === 'captured') toast(t('Payment done. The deposit is held on your card until the return check.'));
  else toast(t('We could not confirm the payment yet. Check Rentals in a minute.'), true);
  rentalsTab = 'renting';
  location.replace('#/rentals');
}

// ---------- pickup and return checks ----------
async function renderHandover(id, kind) {
  const { data: b, error } = await sb.from('bookings').select(`*, items(${ITEM_T()})`).eq('id', id).maybeSingle();
  if (error) throw error;
  if (!b) { location.hash = '#/rentals'; return; }
  const isReturn = kind === 'return';
  const { data: pickup } = isReturn ? await sb.from('handovers').select('*').eq('booking_id', id).eq('kind', 'pickup').maybeSingle() : { data: null };
  const pickupUrls = pickup?.photo_paths?.length ? await photoUrls('handover-photos', pickup.photo_paths) : [];
  const files = [];
  setView(`
    <a class="link" href="#/rentals">${t('← Rentals')}</a>
    <div class="stack"><span class="meta">${esc(bookingTitle(b))}</span><h1>${t(isReturn ? 'Return check' : 'Pickup check')}</h1>
    <p class="muted">${t(isReturn ? 'Check the item together with the renter. Tap Accepted only when everything is fine; this closes the rental.' : 'Check the item together before it leaves. Photos show the condition at pickup if there is a question later.')}</p></div>
    ${isReturn && pickupUrls.length ? `<div class="card stack"><h3>${t('Photos from pickup')}</h3><div class="previews">${pickupUrls.map((u) => `<div class="preview"><img src="${u}" alt="${t('Pickup photo')}"></div>`).join('')}</div></div>` : ''}
    <form id="ho" class="stack">
      <div class="stack">${CHECKLIST.map(([k, label]) => `<label class="check"><input type="checkbox" name="${k}"><span>${esc(t(label))}</span></label>`).join('')}</div>
      <div class="card">${photoPicker('hp', t('Photos of the item now (at least one)'))}</div>
      <label class="field">${t('Notes')}<textarea id="notes" maxlength="500" placeholder="${t('Anything to remember, for example a small scratch on the side.')}"></textarea></label>
      ${isReturn && b.payment_status === 'authorized' && Number(b.deposit) > 0 ? `<label class="field">${t('Charge for damage from the deposit (€)')}<input id="damage-charge" type="number" min="0" max="${b.deposit}" step="0.01" value="0" inputmode="decimal"><small>${t('Leave 0 if everything is fine. Up to {sum}. Agree on it with the renter and describe it in the notes.', { sum: eur(b.deposit) })}</small></label>` : ''}
      <button class="btn block" id="ok">${t(isReturn ? 'Accepted, close the rental' : 'Confirm pickup')}</button>
    </form>`);
  bindPhotoPicker('hp', files);
  document.getElementById('ho').addEventListener('submit', async (e) => {
    e.preventDefault();
    if (!files.length) { toast(t('Add at least one photo of the item.'), true); return; }
    const box = (k) => e.target.querySelector(`input[type="checkbox"][name="${k}"]`);
    const checklist = Object.fromEntries(CHECKLIST.map(([k]) => [k, box(k).checked]));
    const damage = Number(document.getElementById('damage-charge')?.value || 0);
    if (damage < 0 || damage > Number(b.deposit)) { toast(t('The damage charge can be up to {sum}.', { sum: eur(b.deposit) }), true); return; }
    if (damage > 0 && !document.getElementById('notes').value.trim()) { toast(t('Describe the damage in the notes.'), true); return; }
    if (isReturn && !damage && !Object.values(checklist).every(Boolean)) {
      const missing = box(CHECKLIST.find(([k]) => !checklist[k])[0]);
      missing.closest('label').scrollIntoView({ behavior: 'smooth', block: 'center' });
      missing.focus({ preventScroll: true });
      toast(t('Tick every point before accepting. If something is wrong, add a note and talk to the renter first.'), true);
      return;
    }
    const btn = document.getElementById('ok');
    busy(btn, true, t('Saving photos…'));
    try {
      const photo_paths = await uploadPhotos('handover-photos', `${id}/${kind}`, files);
      const { error: e1 } = await sb.from('handovers').insert({ booking_id: id, kind, checklist, photo_paths, notes: document.getElementById('notes').value.trim() || null, created_by: me.id });
      if (e1) throw e1;
      const { error: e2 } = await sb.from('bookings').update({ status: isReturn ? 'completed' : 'picked_up' }).eq('id', id);
      if (e2) throw e2;
      if (isReturn) notify('booking', id);
      if (isReturn && b.payment_status === 'authorized') {
        busy(btn, true, t('Charging the card…'));
        try {
          const r = await pay('settle', id, { damage });
          toast(r.released ? t('Rental closed. {sum} charged, {rel} hold released.', { sum: eur(r.captured), rel: eur(r.released) }) : t('Rental closed. {sum} charged.', { sum: eur(r.captured) }));
          if (r.payout) setTimeout(() => toast(r.payout.status === 'sent'
            ? t('Your share, {sum}, is on its way to your bank account.', { sum: eur(r.payout.amount) })
            : t('Your share, {sum}, is waiting. Set up payouts in Profile to receive it.', { sum: eur(r.payout.amount) })), 3500);
        } catch (err) { fail(err); }
      } else toast(t(isReturn ? 'Rental closed. Thank you!' : 'Pickup confirmed. Enjoy!'));
      location.hash = isReturn ? '#/review/' + id : '#/rentals';
    } catch (err) { fail(err); busy(btn, false); }
  });
}

// ---------- rental agreement for one booking ----------
async function renderAgreement(id) {
  const { data: b, error } = await sb.from('bookings')
    .select(`*, items(${ITEM_T()},item_value), renter:profiles!bookings_renter_id_fkey(display_name), owner:profiles!bookings_owner_id_fkey(display_name)`)
    .eq('id', id).maybeSingle();
  if (error) throw error;
  if (!b) { location.hash = '#/rentals'; return; }
  const when = (ts) => ts ? new Date(ts).toLocaleString(locale(), { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' }) : '';
  const d = {
    owner: b.owner?.display_name || t('ShareShelf user'), renter: b.renter?.display_name || t('ShareShelf user'),
    item: b.items?.title || t('Item'), period: `${fmtDate(b.start_date)} – ${fmtDate(b.end_date)}`,
    rent: eur(b.total), fee: eur(b.service_fee), deposit: eur(b.deposit), value: b.items?.item_value != null ? eur(b.items.item_value) : '',
    renterOk: when(b.renter_agreed_at), ownerOk: when(b.owner_agreed_at), id: b.id.slice(0, 8).toUpperCase(), version: b.agreement_version,
  };
  setView(`
    <a class="link" href="#/rentals">${t('← Rentals')}</a>
    <article class="card agreement stack">${agreementHtml(getLang(), d)}</article>
    <button class="btn secondary" id="print">${t('Print or save as PDF')}</button>`);
  document.getElementById('print').onclick = () => window.print();
}

// ---------- ratings ----------
async function renderReview(id) {
  const { data: b, error } = await sb.from('bookings').select(`*, items(${ITEM_T()}), renter:profiles!bookings_renter_id_fkey(display_name), owner:profiles!bookings_owner_id_fkey(display_name)`).eq('id', id).maybeSingle();
  if (error) throw error;
  if (!b) { location.hash = '#/rentals'; return; }
  const iAmOwner = b.owner_id === me.id;
  const otherName = iAmOwner ? b.renter?.display_name : b.owner?.display_name;
  let rating = 0;
  setView(`
    <a class="link" href="#/rentals">${t('← Rentals')}</a>
    <h1>${t('Rate {name}', { name: esc(otherName || t('the other person')) })}</h1>
    <p class="muted">${esc(bookingTitle(b))}</p>
    <form id="rv" class="stack card">
      <div class="stars" role="group" aria-label="${t('Rating')}">${[1, 2, 3, 4, 5].map((n) => `<button type="button" data-n="${n}" aria-pressed="false" aria-label="${n} star${n > 1 ? 's' : ''}">★</button>`).join('')}</div>
      <label class="field">${t('Comment (optional)')}<textarea id="cm" maxlength="500"></textarea></label>
      <button class="btn block" id="rs">${t('Send rating')}</button>
    </form>`);
  document.querySelector('.stars').addEventListener('click', (e) => {
    const n = Number(e.target.dataset?.n); if (!n) return;
    rating = n;
    document.querySelectorAll('.stars button').forEach((s) => s.setAttribute('aria-pressed', Number(s.dataset.n) <= n));
  });
  document.getElementById('rv').addEventListener('submit', async (e) => {
    e.preventDefault();
    if (!rating) { toast(t('Choose 1 to 5 stars.'), true); return; }
    const btn = document.getElementById('rs');
    busy(btn, true);
    const { error: err } = await sb.from('reviews').insert({ booking_id: id, reviewer_id: me.id, reviewee_id: iAmOwner ? b.renter_id : b.owner_id, rating, comment: document.getElementById('cm').value.trim() || null });
    if (err) { fail(err); busy(btn, false); return; }
    toast(t('Thanks for your rating.'));
    location.hash = '#/rentals';
  });
}


// ---------- chat ----------
async function refreshUnread() {
  if (!me) return;
  try { await countUnread(); } catch (err) { console.warn('Unread count unavailable', err); }
}
async function countUnread() {
  const [{ data: msgs }, { data: reads }] = await Promise.all([
    sb.from('messages').select('booking_id,created_at').neq('sender_id', me.id).order('created_at', { ascending: false }).limit(500),
    sb.from('chat_reads').select('booking_id,last_read_at').eq('user_id', me.id),
  ]);
  const last = Object.fromEntries((reads || []).map((r) => [r.booking_id, r.last_read_at]));
  unreadByBooking = {};
  for (const m of msgs || []) {
    if (m.booking_id === openChatId) continue;
    if (!last[m.booking_id] || m.created_at > last[m.booking_id]) unreadByBooking[m.booking_id] = (unreadByBooking[m.booking_id] || 0) + 1;
  }
  const total = Object.values(unreadByBooking).reduce((a, b) => a + b, 0);
  const link = tabs.querySelector('[data-tab="rentals"]');
  let dot = link.querySelector('.tab-badge');
  if (!dot) { dot = document.createElement('span'); dot.className = 'tab-badge'; link.appendChild(dot); }
  dot.textContent = total > 9 ? '9+' : String(total);
  dot.hidden = total === 0;
}
async function watchInbox() {
  if (inboxChannel) sb.removeChannel(inboxChannel);
  await sb.realtime.setAuth();
  inboxChannel = sb.channel('inbox-' + me.id)
    .on('postgres_changes', { event: 'INSERT', schema: 'public', table: 'messages' }, (p) => {
      if (p.new.sender_id !== me.id && p.new.booking_id !== openChatId) {
        refreshUnread();
        if (!location.hash.startsWith('#/chat/')) toast(t('New message in your rentals.'));
      }
    })
    .subscribe();
}
async function markRead(bookingId) {
  await sb.from('chat_reads').upsert({ booking_id: bookingId, user_id: me.id, last_read_at: new Date().toISOString() });
}
function messageHtml(m, urls) {
  const mine = m.sender_id === me.id;
  const time = new Date(m.created_at).toLocaleTimeString(locale(), { hour: '2-digit', minute: '2-digit' });
  const img = m.photo_path && urls[m.photo_path] ? `<img src="${urls[m.photo_path]}" alt="${t('Photo in chat')}">` : (m.photo_path ? `<span class="muted small">${t('Photo')}</span>` : '');
  return `<div class="msg ${mine ? 'mine' : ''}" data-id="${m.id}">${img}${m.body ? `<p>${esc(m.body)}</p>` : ''}<time>${time}</time></div>`;
}
async function renderChat(id) {
  const { data: b, error } = await sb.from('bookings')
    .select(`*, items(${ITEM_T()}), renter:profiles!bookings_renter_id_fkey(display_name), owner:profiles!bookings_owner_id_fkey(display_name)`)
    .eq('id', id).maybeSingle();
  if (error) throw error;
  if (!b) { location.hash = '#/rentals'; return; }
  if (chatChannel) { sb.removeChannel(chatChannel); chatChannel = null; }
  openChatId = id;
  const owner = b.owner_id === me.id;
  const other = (owner ? b.renter?.display_name : b.owner?.display_name) || t('ShareShelf user');
  const closed = ['declined', 'cancelled'].includes(b.status);
  setView(`
    <a class="link" href="#/rentals">${t('← Rentals')}</a>
    <div class="stack" style="gap:2px"><h1>${esc(other)}</h1><span class="meta">${esc(bookingTitle(b))} · ${fmtDate(b.start_date)} – ${fmtDate(b.end_date)} · <span class="status ${b.status}">${t(STATUS_TEXT[b.status])}</span></span></div>
    <div class="chat" id="chat" aria-live="polite">
      ${b.renter_message ? `<div class="msg ${owner ? '' : 'mine'}"><p>${esc(b.renter_message)}</p><time>${t('Booking request')}</time></div>` : ''}
      ${b.owner_note ? `<div class="msg ${owner ? 'mine' : ''}"><p>${esc(b.owner_note)}</p><time>${t('Reply on confirmation')}</time></div>` : ''}
      <p class="muted small center" id="chat-loading">${t('Loading messages…')}</p>
    </div>
    ${closed ? `<p class="muted center">${t('This booking is closed, so the chat is read-only.')}</p>` : `
    <form id="composer" class="composer">
      <label class="icon-btn" for="chat-photo" title="${t('Send a photo')}" aria-label="${t('Send a photo')}"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 8h3l2-3h6l2 3h3v11H4z"/><circle cx="12" cy="13" r="3.5"/></svg></label>
      <input class="sr-only" id="chat-photo" type="file" accept="image/*">
      <textarea id="chat-text" rows="1" maxlength="2000" placeholder="${t('Write a message')}" aria-label="${t('Message')}"></textarea>
      <button class="btn" id="chat-send" aria-label="${t('Send')}">${t('Send')}</button>
    </form>`}`);
  const box = document.getElementById('chat');
  const seen = new Set();
  const scrollDown = () => window.scrollTo(0, document.body.scrollHeight);
  const add = async (list) => {
    const fresh = list.filter((m) => !seen.has(m.id));
    if (!fresh.length) return;
    fresh.forEach((m) => seen.add(m.id));
    const paths = fresh.map((m) => m.photo_path).filter(Boolean);
    const urls = {};
    if (paths.length) (await photoUrls('handover-photos', paths)).forEach((u, i) => { urls[paths[i]] = u; });
    box.insertAdjacentHTML('beforeend', fresh.map((m) => messageHtml(m, urls)).join(''));
    scrollDown();
  };
  const { data: msgs, error: e2 } = await sb.from('messages').select('*').eq('booking_id', id).order('created_at');
  document.getElementById('chat-loading')?.remove();
  if (e2) throw e2;
  if (!msgs.length) box.insertAdjacentHTML('beforeend', `<p class="muted small center" id="chat-empty">${t('Agree on the time and place for the handover here.')}</p>`);
  await add(msgs);
  await markRead(id);
  refreshUnread();
  await sb.realtime.setAuth();
  chatChannel = sb.channel('chat-' + id)
    .on('postgres_changes', { event: 'INSERT', schema: 'public', table: 'messages', filter: `booking_id=eq.${id}` }, async (p) => {
      document.getElementById('chat-empty')?.remove();
      await add([p.new]);
      markRead(id);
    })
    .subscribe();
  if (closed) return;
  const text = document.getElementById('chat-text');
  const send = async (body, photo_path = null) => {
    const { data, error: e3 } = await sb.from('messages').insert({ booking_id: id, sender_id: me.id, body: body || null, photo_path }).select().single();
    if (e3) throw e3;
    notify('message', data.id);
    document.getElementById('chat-empty')?.remove();
    await add([data]);
  };
  text.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); document.getElementById('composer').requestSubmit(); }
  });
  document.getElementById('composer').addEventListener('submit', async (e) => {
    e.preventDefault();
    const body = text.value.trim();
    if (!body) return;
    const btn = document.getElementById('chat-send');
    btn.disabled = true;
    try { await send(body); text.value = ''; } catch (err) { fail(err); } finally { btn.disabled = false; text.focus(); }
  });
  document.getElementById('chat-photo').addEventListener('change', async (e) => {
    const f = e.target.files[0]; e.target.value = '';
    if (!f) return;
    toast(t('Sending photo…'));
    try {
      const [path] = await uploadPhotos('handover-photos', `${id}/chat`, [await compress(f)]);
      await send(null, path);
    } catch (err) { fail(err); }
  });
}

// ---------- profile ----------
// ---------- owner payouts (Stripe Connect) ----------
async function startPayouts(btn) {
  if (btn) busy(btn, true, t('Opening Stripe…'));
  try {
    const { url } = await pay('connect', undefined, { return_url: location.origin + location.pathname });
    location.href = url;
  } catch (err) { if (btn) busy(btn, false); fail(err); if (!btn) location.hash = '#/me'; }
}
// Stripe sends the owner back here after onboarding. Check the account, send waiting payouts.
async function renderPayoutsReturn() {
  setView(`<p class="muted">${t('Checking your payout account…')}</p>`);
  try {
    const r = await pay('connect_status');
    await loadProfile();
    if (r.status === 'active') toast(r.sent ? t('Payouts are on. {n} payout(s) on the way to your bank.', { n: r.sent }) : t('Payouts are on.'));
    else toast(t('Stripe is still checking your details. We will send your money as soon as it is done.'));
  } catch (err) { fail(err); }
  let back = null;
  try { back = sessionStorage.getItem('ss-after-verify'); sessionStorage.removeItem('ss-after-verify'); } catch { /* private mode */ }
  if (back === 'rentals') { rentalsTab = 'lending'; location.hash = '#/rentals'; } else location.hash = '#/me';
}
function payoutsCard(acc, waiting) {
  const wait = waiting > 0 ? `<p class="small"><b>${t('Waiting for you: {sum}', { sum: eur(waiting) })}</b></p>` : '';
  if (!acc) return `<section class="card stack" id="payouts"><h2>${t('Verification and payouts')}</h2>
    <p class="muted small">${t('You can list items without it. To confirm a rental and get paid, verify your identity with Stripe once; it usually takes a few minutes. Then the rent goes straight to your bank account.')}</p>${wait}
    <button class="btn" data-pay="connect">${t('Verify with Stripe')}</button></section>`;
  if (acc.status === 'active') return `<section class="card stack" id="payouts"><h2>${t('Verification and payouts')} <span class="status completed">${t('Verified')}</span></h2>
    <p class="muted small">${t('After each return check your share is sent to your bank account through Stripe, automatically. The first payout can take up to 2 weeks, later ones usually a few days.')}</p>${wait}
    <div class="row"><button class="btn secondary" data-pay="dashboard">${t('Open Stripe')}</button>${waiting > 0 ? `<button class="btn secondary" data-pay="status">${t('Send waiting payouts')}</button>` : ''}</div></section>`;
  return `<section class="card stack" id="payouts"><h2>${t('Verification and payouts')} <span class="status requested">${t(acc.status === 'restricted' ? 'Needs info' : 'In review')}</span></h2>
    <p class="muted small">${t(acc.status === 'restricted' ? 'Stripe needs more information before it can pay you.' : 'Stripe is checking your details, or some are still missing.')}</p>${wait}
    <div class="row"><button class="btn" data-pay="connect">${t('Continue setup')}</button><button class="btn secondary" data-pay="status">${t('Check status')}</button></div></section>`;
}
async function onPayoutsAction(e) {
  const btn = e.target.closest('[data-pay]'); if (!btn) return;
  const act = btn.dataset.pay;
  if (act === 'connect') return startPayouts(btn);
  busy(btn, true);
  try {
    if (act === 'dashboard') { const { url } = await pay('dashboard'); busy(btn, false); window.open(url, '_blank', 'noopener'); return; }
    const r = await pay('connect_status');
    await loadProfile();
    toast(r.status === 'active' ? (r.sent ? t('Payouts are on. {n} payout(s) on the way to your bank.', { n: r.sent }) : t('Payouts are on.')) : t('Stripe is still checking your details. We will send your money as soon as it is done.'));
    renderMe();
  } catch (err) { busy(btn, false); fail(err); }
}

// "Your earnings": one row per paid rental of the owner and where its money is now.
// Built from our own tables only; exact bank dates live in the owner's Stripe dashboard.
function earningsCard(rows, acc) {
  if (!rows.length) return '';
  let sent = 0, coming = 0;
  const line = (b) => {
    const po = Array.isArray(b.payouts) ? b.payouts[0] : b.payouts;
    const amount = po ? Number(po.amount) : Number(b.total) + Number(b.damage_charge || 0);
    let state, tone = '';
    if (b.payment_status === 'authorized') { state = t('After the return check'); coming += amount; }
    else if (po?.status === 'sent') { state = po.transfer_id === 'cash' ? t('Paid in cash') : t('Sent {date} · on its way to your bank', { date: fmtDate(String(po.sent_at).slice(0, 10)) }); tone = 'ok'; sent += amount; }
    else if (po?.status === 'failed') { state = t('Not sent yet. We try again when you open your Profile.'); tone = 'warn'; coming += amount; }
    else { state = acc?.status === 'active' ? t('Being sent') : t('Waiting: verify with Stripe to receive it'); tone = acc?.status === 'active' ? '' : 'warn'; coming += amount; }
    const title = b.items?.title || t('Item');
    return `<li class="earn-row ${tone}"><div><b>${esc(title)}</b><span class="meta">${fmtDate(b.start_date)}${b.end_date !== b.start_date ? ' – ' + fmtDate(b.end_date) : ''} · ${state}</span></div><b class="earn-sum">${eur(amount)}</b></li>`;
  };
  const list = rows.map(line).join('');
  return `<section class="card stack" id="earnings"><h2>${t('Your earnings')}</h2>
    <div class="earn-tot"><div><span class="meta">${t('Sent to you')}</span><b>${eur(sent)}</b></div><div><span class="meta">${t('On the way')}</span><b>${eur(coming)}</b></div></div>
    <ul class="earn-list">${list}</ul>
    <p class="meta">${t('Stripe pays into your bank every day; the first payout can take up to 2 weeks. Exact dates are in Stripe.')}</p></section>`;
}

async function renderMe() {
  const [{ data: items, error }, { data: revs }, { data: acc }, { data: pend }, { data: team }, { count: invited }, { data: earned }] = await Promise.all([
    sb.from('items').select('id,title,price_per_day,is_active,photo_paths,renewed_at,auto_hidden_at,area_lat').eq('owner_id', me.id).eq('archived', false).order('created_at', { ascending: false }),
    sb.from('reviews').select('rating').eq('reviewee_id', me.id),
    sb.from('payout_accounts').select('status').eq('user_id', me.id).maybeSingle(),
    sb.from('payouts').select('amount').eq('owner_id', me.id).in('status', ['waiting', 'failed']),
    sb.from('team_members').select('user_id').eq('user_id', me.id).maybeSingle(),
    sb.from('profiles').select('id', { count: 'exact', head: true }).eq('referred_by', me.id),
    sb.from('bookings').select('id,start_date,end_date,payment_status,total,damage_charge,items(title),payouts(status,amount,sent_at,transfer_id)')
      .eq('owner_id', me.id).in('payment_status', ['authorized', 'captured']).order('start_date', { ascending: false }).limit(30),
  ]);
  const waiting = (pend || []).reduce((s, p) => s + Number(p.amount), 0);
  if (error) throw error;
  const avg = revs?.length ? (revs.reduce((s, r) => s + r.rating, 0) / revs.length).toFixed(1) : null;
  setView(`
    <h1>${esc(profile?.display_name || t('Profile'))}${verifiedBadge(profile)}</h1>
    <p class="muted">${esc(me.email)}${avg ? ` · ★ ${avg} (${revs.length})` : ''}</p>
    <form id="pf" class="card stack">
      <label class="field">${t('First name')}<input id="pn" maxlength="60" required value="${esc(profile?.display_name || '')}"></label>
      <label class="check"><input type="checkbox" id="pe"${profile?.email_notifications === false ? '' : ' checked'}><span>${t('Email me about booking requests, confirmations and new messages')}</span></label>
      <label class="field">${t('Home district')}<select id="pd"><option value="">${t('Not set')}</option>${DISTRICTS.map((d) => `<option value="${esc(d)}"${profile?.district === d ? ' selected' : ''}>${esc(t(d))}</option>`).join('')}</select></label>
      <button class="btn secondary" id="ps">${t('Save profile')}</button>
    </form>
    ${payoutsCard(acc, waiting)}
    ${earningsCard(earned || [], acc)}
    <section class="card stack" id="invite"><h2>${t('Invite friends')}</h2>
      <p class="muted small">${t('Every neighbour who joins makes the catalogue bigger. Send your link to your building chat, class or friends.')}${invited ? ' <b>' + t('{n} joined with your link.', { n: invited }) + '</b>' : ''}</p>
      <button class="btn" id="inv-go">${t('Share your invite link')}</button></section>
    ${team ? `<a class="card spread pilot-link" href="#/pilot"><b>${t('Pilot dashboard')}</b><span aria-hidden="true">›</span></a>` : ''}
    <section class="stack">
      <h2>${t('Your items')}</h2>
      ${items.length ? items.map((i) => `<div class="card stack" style="gap:8px">
        <div class="spread"><a href="#/item/${i.id}" style="min-width:0;overflow:hidden;text-overflow:ellipsis"><b>${esc(i.title)}</b></a><span class="meta">${t('{price} / day', { price: eur(i.price_per_day) })}${i.is_active ? '' : ' · ' + t('hidden')}</span></div>
        ${i.is_active && i.area_lat == null ? `<p class="meta"><a href="#/edit/${i.id}">${t('Add a place')}</a> · ${t('so neighbours see how far it is')}</p>` : ''}
        ${i.auto_hidden_at && !i.is_active ? `<p class="meta">${t('Hidden automatically after 30 days without changes.')}</p>` : i.is_active && daysLeft(i) <= 7 ? `<p class="note">${t('Hides from the catalogue in {n} d. Still renting it out?', { n: daysLeft(i) })}</p><button class="btn secondary" data-renew="${i.id}">${t('Still available')}</button>` : ''}
        <div class="row small"><a class="link" href="#/edit/${i.id}">${t('Edit')}</a><button class="link" data-toggle="${i.id}">${t(i.is_active ? 'Hide' : 'Show again')}</button><button class="link danger-link" data-del="${i.id}">${t('Delete')}</button></div>
      </div>`).join('') : `<p class="muted">${t('You have not listed anything yet.')} <a href="#/new">${t('List an item')}</a></p>`}
    </section>
    <p class="center"><a class="link" href="#/welcome">${t('How ShareShelf works')}</a></p>
    <button class="btn danger block" id="out">${t('Sign out')}</button>`);
  document.getElementById('pf').addEventListener('submit', async (e) => {
    e.preventDefault();
    const btn = document.getElementById('ps');
    busy(btn, true);
    const { data, error: err } = await sb.from('profiles').update({ display_name: document.getElementById('pn').value.trim(), district: document.getElementById('pd').value || null, email_notifications: document.getElementById('pe').checked }).eq('id', me.id).select().single();
    busy(btn, false);
    if (err) { fail(err); return; }
    profile = data; toast(t('Profile saved.')); renderMe();
  });
  const byId = Object.fromEntries(items.map((i) => [i.id, i]));
  view.querySelectorAll('[data-toggle]').forEach((b) => b.addEventListener('click', () => toggleItem(byId[b.dataset.toggle], renderMe)));
  view.querySelectorAll('[data-renew]').forEach((b) => b.addEventListener('click', () => renewItem(byId[b.dataset.renew], renderMe)));
  view.querySelectorAll('[data-del]').forEach((b) => b.addEventListener('click', () => removeItem(byId[b.dataset.del], b, renderMe)));
  document.getElementById('payouts')?.addEventListener('click', onPayoutsAction);
  document.getElementById('inv-go').onclick = () => shareLink(inviteUrl(), t('Rent everyday things from neighbours in Tallinn. Join me on ShareShelf.'));
  // Stripe may have finished its check since the last visit: ask once, quietly.
  // Once per visit: Stripe may have finished its check, and any payout that is missing or
  // failed (for example after a Stripe outage) is sent now. Quiet unless money moved.
  if (acc && !renderMe.checked) {
    renderMe.checked = true;
    pay('connect_status').then(async (r) => {
      if (r.sent) toast(t('{n} payout(s) on the way to your bank.', { n: r.sent }));
      if (r.sent || (r.status === 'active' && acc.status !== 'active')) { await loadProfile(); if (location.hash === '#/me') renderMe(); }
    }).catch(() => {});
  }
  document.getElementById('out').onclick = () => sb.auth.signOut();
}

// ---------- start ----------
async function loadProfile() {
  const { data } = await sb.from('profiles').select('*').eq('id', me.id).maybeSingle();
  profile = data;
  saveLang();
  claimReferral();
  claimSource().catch(() => {});
}
// Emails go out in the language the person uses the app in.
function saveLang() {
  if (!me || !profile || profile.lang === getLang()) return;
  profile.lang = getLang();
  sb.from('profiles').update({ lang: profile.lang }).eq('id', me.id).then(({ error }) => { if (error) console.warn('lang', error); });
}
async function start() {
  if (!SUPABASE_URL || !SUPABASE_ANON_KEY) {
    setView('<div class="empty"><h3>Almost ready</h3><p class="muted">The app is not connected to its database yet. Add the Supabase URL and anon key to app/config.js.</p></div>');
    return;
  }
  sb = createClient(SUPABASE_URL, SUPABASE_ANON_KEY, { auth: { flowType: 'pkce' } });
  const { data: { session } } = await sb.auth.getSession();
  me = session?.user || null;
  const q = new URLSearchParams(location.search);
  if (q.get('ref')) {
    try { localStorage.setItem('ss-ref', q.get('ref')); } catch { /* private mode */ }
    q.delete('ref');
    history.replaceState(null, '', location.pathname + (q.toString() ? '?' + q : '') + location.hash);
  }
  const src = q.get('src') || q.get('utm_source');
  if (src) {
    rememberSource(src);
    q.delete('src'); q.delete('utm_source'); q.delete('utm_medium'); q.delete('utm_campaign');
    history.replaceState(null, '', location.pathname + (q.toString() ? '?' + q : '') + location.hash);
  }
  if (q.has('code') || q.has('error')) {
    if (q.get('error_description')) toast(q.get('error_description'), true);
    history.replaceState(null, '', location.pathname + '#/');
  }
  if (me) { await loadProfile(); watchInbox(); refreshUnread(); }
  sb.auth.onAuthStateChange(async (_evt, s) => {
    const was = me?.id;
    me = s?.user || null;
    if (me && me.id !== was) { await loadProfile(); watchInbox(); refreshUnread(); location.hash = '#/'; router(); }
    if (!me && was) {
      profile = null; unreadByBooking = {};
      if (inboxChannel) { sb.removeChannel(inboxChannel); inboxChannel = null; }
      location.hash = '#/login'; router();
    }
  });
  window.addEventListener('hashchange', router);
  router();
}
// Static labels in index.html carry data-i18n with their English text.
function applyShell() {
  document.documentElement.lang = getLang();
  document.querySelectorAll('[data-i18n]').forEach((el) => { el.textContent = t(el.dataset.i18n); });
  const sel = document.getElementById('lang');
  if (sel) sel.value = getLang();
}
document.getElementById('lang')?.addEventListener('change', (e) => { setLang(e.target.value); applyShell(); saveLang(); router(); });
// Theme: follows the phone unless the user picked one here or on shareshelf.ee.
const darkQuery = matchMedia('(prefers-color-scheme: dark)');
const isDark = () => (document.documentElement.getAttribute('data-theme') || (darkQuery.matches ? 'dark' : 'light')) === 'dark';
function paintThemeColor() { document.getElementById('theme-color')?.setAttribute('content', isDark() ? '#141513' : '#F6F4EF'); }
document.getElementById('theme')?.addEventListener('click', () => {
  const next = isDark() ? 'light' : 'dark';
  document.documentElement.setAttribute('data-theme', next);
  try { localStorage.setItem('ss-theme', next); } catch { /* private mode */ }
  paintThemeColor();
});
darkQuery.addEventListener?.('change', paintThemeColor);
paintThemeColor();
applyShell();

if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(() => {});

// A tab left open for hours keeps old code. Check for a newer version and offer a reload.
async function checkForUpdate() {
  try {
    const live = (await (await fetch('version.txt?t=' + Date.now(), { cache: 'no-store' })).text()).trim();
    if (APP_VERSION && live && live !== APP_VERSION && !document.getElementById('update-bar')) {
      const bar = document.createElement('button');
      bar.id = 'update-bar'; bar.type = 'button'; bar.className = 'update-bar';
      bar.textContent = t('A new version of ShareShelf is ready. Tap to update.');
      bar.onclick = () => location.reload();
      document.body.appendChild(bar);
    }
  } catch { /* offline: try again later */ }
}
setInterval(checkForUpdate, 5 * 60 * 1000);
document.addEventListener('visibilitychange', () => { if (!document.hidden) checkForUpdate(); });
start();
