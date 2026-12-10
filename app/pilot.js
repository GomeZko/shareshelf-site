// Pilot dashboard markup, shared by the app (#/pilot) and the team page (admin.html).
import { t, locale } from './i18n.js?v=27';

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const eur = (n) => '€' + Number(n).toFixed(Number(n) % 1 ? 2 : 0);

export function statsHtml(s) {
  const n = (v) => new Intl.NumberFormat(locale()).format(v);
  const tile = (label, value, hint = '') => `<div class="metric"><span>${label}</span><b>${value}</b>${hint ? `<small>${hint}</small>` : ''}</div>`;
  const max = Math.max(1, ...s.signups.map((d) => d.n));
  const conv = s.requests ? Math.round((s.completed / s.requests) * 100) : 0;
  return `
    <section class="stack"><h2>${t('People')}</h2><div class="metrics">
      ${tile(t('Users'), n(s.users), t('+{n} in 7 days', { n: s.users_7d }))}
      ${tile(t('Verified owners'), n(s.verified))}
      ${tile(t('Active listings'), n(s.items), t('from {n} owners', { n: s.owners }))}
      ${tile(t('Open requests'), n(s.wanted_open), t('{n} found', { n: s.wanted_found }))}
      ${tile(t('Joined via invite'), n(s.referred ?? 0))}
    </div></section>
    <section class="stack"><h2>${t('Rentals')}</h2><div class="metrics">
      ${tile(t('Booking requests'), n(s.requests))}
      ${tile(t('Confirmed'), n(s.confirmed), t('{n} declined or cancelled', { n: s.declined }))}
      ${tile(t('Completed'), n(s.completed), t('{n}% of requests', { n: conv }))}
      ${tile(t('Rating'), s.avg_rating ? `★ ${s.avg_rating}` : '—', t('{n} reviews', { n: s.reviews }))}
    </div></section>
    <section class="stack"><h2>${t('Money')}</h2><div class="metrics">
      ${tile(t('Paid deals'), n(s.paid_deals))}
      ${tile(t('Turnover'), eur(s.gmv))}
      ${tile(t('Service fees'), eur(s.fees))}
      ${tile(t('Held on cards now'), eur(s.held))}
      ${tile(t('Paid to owners'), eur(s.payouts_sent), Number(s.payouts_waiting) ? t('{sum} waiting', { sum: eur(s.payouts_waiting) }) : '')}
    </div></section>
    <section class="card stack"><h2>${t('Sign-ups, last 14 days')}</h2>
      <div class="bars">${s.signups.map((d) => `<div class="bar" title="${d.day}: ${d.n}"><span style="height:${Math.round((d.n / max) * 100)}%"></span><small>${new Date(d.day + 'T00:00:00').getDate()}</small></div>`).join('')}</div>
    </section>
    <section class="card stack"><h2>${t('Listings by category')}</h2>
      ${s.categories.length ? s.categories.map((c) => `<div class="spread"><span>${esc(t(c.category))}</span><b>${c.n}</b></div>`).join('') : `<p class="muted">${t('No listings yet.')}</p>`}
    </section>
    <section class="card stack"><h2>${t('What people are looking for')}</h2>
      ${s.wanted_top.length ? s.wanted_top.map((w) => `<div class="spread"><span>${esc(w.title)}</span><span class="meta">${w.district ? esc(t(w.district)) : ''}</span></div>`).join('') : `<p class="muted">${t('No open requests.')}</p>`}
    </section>`;
}

// Why the team removed a listing. Codes are checked by the database (013) and translated in emails by notify.
const REASONS = {
  prohibited: 'Prohibited item', fake: 'Fake or misleading listing', photos: 'Bad photos or description', duplicate: 'Duplicate listing',
  unsafe: 'Broken or unsafe item', wrong_price: 'Wrong price or value', owner_request: 'The owner asked for it', other: 'Other reason',
};
export const reasonText = (r) => r.reason_code && r.reason_code !== 'other'
  ? t(REASONS[r.reason_code] ?? REASONS.other) + (r.reason ? `. ${r.reason}` : '')
  : r.reason || t(REASONS.other);

// Asks notify to email the owner. True if the email went out.
async function emailOwner(sb, removalId) {
  const { data, error } = await sb.functions.invoke('notify', { body: { type: 'removed', id: removalId } });
  return !error && !!data?.sent;
}

// Team-only: all listings with a Remove button, and the removal log (supabase/011 and 013).
export async function mountTeamItems(sb, box, toast) {
  const [{ data, error }, log] = await Promise.all([sb.rpc('team_items'), sb.rpc('team_removals')]);
  if (!box.isConnected) return;
  if (error || log.error) { box.innerHTML = `<p class="muted">${t('Could not load the listings.')}</p>`; return; }
  let items = data, removals = log.data;
  const date = (d) => new Date(d).toLocaleDateString(locale());
  box.innerHTML = `<h2>${t('All listings')} <span class="meta" id="ti-n"></span></h2>
    <label class="field">${t('Search by item or owner')}<input id="ti-q" type="search"></label>
    <div class="stack" id="ti-list"></div>
    <h2 style="margin-top:20px">${t('Removed listings')}</h2>
    <div class="stack" id="ti-log"></div>`;
  const q = box.querySelector('#ti-q'), list = box.querySelector('#ti-list'), logEl = box.querySelector('#ti-log');
  const draw = () => {
    const s = q.value.trim().toLowerCase();
    const found = items.filter((i) => !s || `${i.title} ${i.owner}`.toLowerCase().includes(s));
    box.querySelector('#ti-n').textContent = `(${found.length})`;
    list.innerHTML = found.map((i) => `<div class="card stack" style="gap:8px" data-item="${i.id}">
      <div class="spread"><b style="min-width:0;overflow-wrap:anywhere">${esc(i.title)}</b><span class="meta">${eur(i.price_per_day)}${i.is_active ? '' : ' · ' + t('hidden')}</span></div>
      <span class="meta" style="overflow-wrap:anywhere">${esc(i.owner)} · ${esc(t(i.district))} · ${date(i.created_at)}</span>
      ${i.open_bookings ? `<span class="meta">${t('Has an open booking, so it cannot be removed yet.')}</span>` : `<div class="row small"><button class="link danger-link" data-ask>${t('Remove')}</button></div>`}
    </div>`).join('') || `<p class="muted">${t('Nothing found.')}</p>`;
  };
  const drawLog = () => {
    logEl.innerHTML = removals.map((r) => `<div class="card stack" style="gap:6px">
      <div class="spread"><b style="min-width:0;overflow-wrap:anywhere">${esc(r.title)}</b><span class="meta">${date(r.created_at)}</span></div>
      <span style="overflow-wrap:anywhere">${esc(reasonText(r))}</span>
      <span class="meta" style="overflow-wrap:anywhere">${t('Owner')}: ${esc(r.owner ?? '—')} · ${t('Removed by')}: ${esc(r.removed_by ?? '—')}</span>
      ${r.emailed_at ? `<span class="meta">✓ ${t('Email sent to the owner')}</span>` : `<div class="row small"><span class="meta">${t('Email not sent')}</span><button class="link" data-mail="${r.id}">${t('Send email')}</button></div>`}
    </div>`).join('') || `<p class="muted">${t('Nothing has been removed yet.')}</p>`;
  };
  const reloadLog = async () => {
    const { data: d } = await sb.rpc('team_removals');
    if (d && box.isConnected) { removals = d; drawLog(); }
  };
  q.addEventListener('input', draw);
  list.addEventListener('click', (e) => {
    const card = e.target.closest('[data-item]');
    if (!card) return;
    if (e.target.closest('[data-cancel]')) { draw(); return; }
    if (!e.target.closest('[data-ask]')) return;
    card.querySelector('.row').outerHTML = `<form class="stack">
      <label class="field">${t('Reason')}<select name="code" required><option value="">${t('Choose a reason')}</option>${Object.entries(REASONS).map(([k, v]) => `<option value="${k}">${t(v)}</option>`).join('')}</select></label>
      <label class="field">${t('Comment for the owner')}<textarea name="note" minlength="3" maxlength="300"></textarea></label>
      <p class="muted small">${t('The owner gets an email with the reason. The item leaves the catalogue for good; past rentals are kept.')}</p>
      <div class="row"><button class="btn danger">${t('Remove listing')}</button><button type="button" class="btn secondary" data-cancel>${t('Cancel')}</button></div></form>`;
    const f = card.querySelector('form').elements;
    f.code.addEventListener('change', () => { f.note.required = f.code.value === 'other'; });
    f.code.focus();
  });
  list.addEventListener('submit', async (e) => {
    e.preventDefault();
    const id = e.target.closest('[data-item]').dataset.item, f = e.target.elements;
    const btn = e.target.querySelector('.btn.danger'); btn.disabled = true;
    const { data: rid, error: err } = await sb.rpc('team_remove_item', { p_item: id, p_code: f.code.value, p_note: f.note.value.trim() });
    if (err) {
      btn.disabled = false;
      toast(t(/ITEM_HAS_ACTIVE_BOOKINGS/.test(err.message) ? 'Has an open booking, so it cannot be removed yet.' : /REASON_REQUIRED/.test(err.message) ? 'Write a reason (at least 3 characters).' : 'Something went wrong. Please try again.'), true);
      return;
    }
    items = items.filter((i) => i.id !== id);
    draw();
    const ok = await emailOwner(sb, rid);
    toast(t(ok ? 'Listing removed. The owner got an email.' : 'Listing removed, but the email was not sent.'), !ok);
    reloadLog();
  });
  logEl.addEventListener('click', async (e) => {
    const btn = e.target.closest('[data-mail]');
    if (!btn) return;
    btn.disabled = true;
    const ok = await emailOwner(sb, btn.dataset.mail);
    toast(t(ok ? 'Email sent to the owner' : 'Email not sent'), !ok);
    btn.disabled = false;
    if (ok) reloadLog();
  });
  draw(); drawLog();
}
