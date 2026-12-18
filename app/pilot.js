// Pilot dashboard markup, shared by the app (#/pilot) and the team page (admin.html).
import { t, locale } from './i18n.js?v=43';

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

// Team-only: pilot goal, returning renters and the last 12 weeks (supabase/018), with a CSV export.
export async function mountWeekly(sb, box) {
  const { data: w, error } = await sb.rpc('pilot_weekly');
  if (!box.isConnected) return;
  if (error) { box.innerHTML = /TEAM_ONLY/.test(error.message) ? '' : `<p class="muted small">${t('Weekly numbers are not available yet.')}</p>`; return; }
  const n = (v) => new Intl.NumberFormat(locale()).format(v);
  const date = (d) => new Date(d + 'T00:00:00').toLocaleDateString(locale(), { day: 'numeric', month: 'short' });
  const g = w.goal, pct = Math.min(100, Math.round((g.done / g.target) * 100));
  const started = new Date() >= new Date(g.start + 'T00:00:00');
  const rep = w.repeat.renters ? Math.round((w.repeat.returning / w.repeat.renters) * 100) : 0;
  const cols = [
    ['week', t('Week')], ['signups', t('Sign-ups')], ['listings', t('New listings')], ['requests', t('Requests')],
    ['completed', t('Completed')], ['repeat_rentals', t('Repeat')], ['damage', t('Damage')], ['turnover', t('Turnover')], ['fees', t('Fees')], ['rating', t('Rating')],
  ];
  const cell = (k, v) => k === 'week' ? date(v) : ['turnover', 'fees'].includes(k) ? eur(v) : k === 'rating' ? (v ? `★ ${v}` : '—') : n(v);
  box.innerHTML = `
    <section class="card stack"><h2>${t('Pilot goal')}</h2>
      <div class="spread"><span>${t('Completed rentals, {from} – {to}', { from: date(g.start), to: date(g.end) })}</span><b>${n(g.done)} / ${n(g.target)}</b></div>
      <div class="goal" role="progressbar" aria-valuemin="0" aria-valuemax="${g.target}" aria-valuenow="${g.done}"><span style="width:${pct}%"></span></div>
      <p class="meta">${started ? t('{n} days left.', { n: g.days_left }) : t('The pilot starts on {date}.', { date: date(g.start) })}
        ${t('Returning renters: {a} of {b} ({p}%).', { a: w.repeat.returning, b: w.repeat.renters, p: rep })}</p>
    </section>
    <section class="card stack"><div class="spread"><h2>${t('Week by week')}</h2><button class="btn secondary" id="wk-csv">${t('Download CSV')}</button></div>
      <div class="table-wrap"><table class="wk"><thead><tr>${cols.map(([, l]) => `<th>${l}</th>`).join('')}</tr></thead>
      <tbody>${w.weeks.map((r) => `<tr>${cols.map(([k]) => `<td>${cell(k, r[k])}</td>`).join('')}</tr>`).join('')}</tbody></table></div>
      <p class="meta">${t('Weeks run Monday to Sunday. A rental counts in the week of its return check.')}</p>
    </section>`;
  box.querySelector('#wk-csv').onclick = () => {
    const rows = [cols.map(([k]) => k).join(','), ...w.weeks.map((r) => cols.map(([k]) => r[k] ?? '').join(','))];
    const a = Object.assign(document.createElement('a'), { href: URL.createObjectURL(new Blob([rows.join('\n')], { type: 'text/csv' })), download: `shareshelf-pilot-weeks.csv` });
    a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  };
}

// Team-only: sign-ups by campaign link (supabase/020) and a maker for new links.
const SOURCE_PRESETS = ['fb-groups', 'telegram', 'reddit', 'instagram', 'tiktok', 'linkedin', 'poster-mainor', 'poster-taltech', 'poster-tlu', 'friends'];
export async function mountSources(sb, box) {
  const { data, error } = await sb.rpc('pilot_sources');
  if (!box.isConnected) return;
  if (error) { box.innerHTML = /TEAM_ONLY/.test(error.message) ? '' : `<p class="muted small">${t('Sources are not available yet.')}</p>`; return; }
  const n = (v) => new Intl.NumberFormat(locale()).format(v);
  const link = (s) => `https://shareshelf.ee/?src=${s}`;
  const rows = data.length ? data.map((r) => `<tr><td>${r.source === 'direct' ? t('No link (direct)') : `<code>${r.source}</code>`}</td><td>${n(r.signups)}</td><td>${n(r.listers)}</td><td>${n(r.requesters)}</td><td>${n(r.completed)}</td></tr>`).join('')
    : `<tr><td colspan="5" class="muted">${t('No sign-ups yet.')}</td></tr>`;
  box.innerHTML = `
    <section class="card stack"><h2>${t('Where people come from')}</h2>
      <div class="table-wrap"><table class="wk"><thead><tr><th>${t('Source')}</th><th>${t('Sign-ups')}</th><th>${t('Listed an item')}</th><th>${t('Sent a request')}</th><th>${t('Completed')}</th></tr></thead>
      <tbody>${rows}</tbody></table></div>
      <p class="meta">${t('Team accounts are not counted. A person counts once, under the first link they opened.')}</p>
    </section>
    <section class="card stack"><h2>${t('Campaign links')}</h2>
      <p class="meta">${t('Use a different link for each place you post. Tap a link to copy it.')}</p>
      <ul class="src-links">${SOURCE_PRESETS.map((s) => `<li><button class="link" data-copy="${link(s)}">${link(s)}</button></li>`).join('')}</ul>
      <form class="src-make" id="src-make"><input name="name" placeholder="${t('e.g. poster-kristiine')}" aria-label="${t('Name for a new link')}" autocomplete="off" autocapitalize="none"><button class="btn secondary">${t('Make link')}</button></form>
      <p class="meta" id="src-out" hidden></p>
    </section>`;
  const copy = async (url, btn) => {
    try { await navigator.clipboard.writeText(url); } catch { prompt('', url); return; }
    const old = btn.textContent; btn.textContent = t('Link copied.'); setTimeout(() => { btn.textContent = old; }, 1500);
  };
  box.querySelectorAll('[data-copy]').forEach((b) => { b.onclick = () => copy(b.dataset.copy, b); });
  box.querySelector('#src-make').onsubmit = (e) => {
    e.preventDefault();
    const v = e.target.name.value.toLowerCase().trim().replace(/[^a-z0-9-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40);
    const out = box.querySelector('#src-out');
    if (!v) { out.hidden = true; return; }
    out.hidden = false;
    out.innerHTML = `<button class="link" data-copy="${link(v)}">${link(v)}</button>`;
    const b = out.querySelector('button'); b.onclick = () => copy(link(v), b); copy(link(v), b);
  };
}
