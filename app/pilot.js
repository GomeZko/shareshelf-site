// Pilot dashboard markup, shared by the app (#/pilot) and the team page (admin.html).
import { t, locale } from './i18n.js?v=24';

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

// Team-only list of all listings with a Remove button (see supabase/011_team_remove_items.sql).
export async function mountTeamItems(sb, box, toast) {
  const { data, error } = await sb.rpc('team_items');
  if (!box.isConnected) return;
  if (error) { box.innerHTML = `<p class="muted">${t('Could not load the listings.')}</p>`; return; }
  let items = data;
  box.innerHTML = `<h2>${t('All listings')} <span class="meta" id="ti-n"></span></h2>
    <label class="field">${t('Search by item or owner')}<input id="ti-q" type="search"></label>
    <div class="stack" id="ti-list"></div>`;
  const q = box.querySelector('#ti-q'), list = box.querySelector('#ti-list');
  const draw = () => {
    const s = q.value.trim().toLowerCase();
    const found = items.filter((i) => !s || `${i.title} ${i.owner}`.toLowerCase().includes(s));
    box.querySelector('#ti-n').textContent = `(${found.length})`;
    list.innerHTML = found.map((i) => `<div class="card stack" style="gap:8px" data-item="${i.id}">
      <div class="spread"><b style="min-width:0;overflow-wrap:anywhere">${esc(i.title)}</b><span class="meta">${eur(i.price_per_day)}${i.is_active ? '' : ' · ' + t('hidden')}</span></div>
      <span class="meta" style="overflow-wrap:anywhere">${esc(i.owner)} · ${esc(t(i.district))} · ${new Date(i.created_at).toLocaleDateString(locale())}</span>
      ${i.open_bookings ? `<span class="meta">${t('Has an open booking, so it cannot be removed yet.')}</span>` : `<div class="row small"><button class="link danger-link" data-ask>${t('Remove')}</button></div>`}
    </div>`).join('') || `<p class="muted">${t('Nothing found.')}</p>`;
  };
  q.addEventListener('input', draw);
  list.addEventListener('click', (e) => {
    const card = e.target.closest('[data-item]');
    if (!card) return;
    if (e.target.closest('[data-cancel]')) { draw(); return; }
    if (!e.target.closest('[data-ask]')) return;
    card.querySelector('.row').outerHTML = `<form class="stack"><label class="field">${t('Reason (the owner can see it)')}<input name="reason" minlength="3" maxlength="300" required></label>
      <p class="muted small">${t('The item leaves the catalogue for good. Past rentals are kept.')}</p>
      <div class="row"><button class="btn danger">${t('Remove listing')}</button><button type="button" class="btn secondary" data-cancel>${t('Cancel')}</button></div></form>`;
    card.querySelector('input').focus();
  });
  list.addEventListener('submit', async (e) => {
    e.preventDefault();
    const id = e.target.closest('[data-item]').dataset.item;
    const btn = e.target.querySelector('.btn.danger'); btn.disabled = true;
    const { error: err } = await sb.rpc('team_remove_item', { p_item: id, p_reason: e.target.elements.reason.value.trim() });
    if (err) {
      btn.disabled = false;
      toast(t(/ITEM_HAS_ACTIVE_BOOKINGS/.test(err.message) ? 'Has an open booking, so it cannot be removed yet.' : /REASON_REQUIRED/.test(err.message) ? 'Write a reason (at least 3 characters).' : 'Something went wrong. Please try again.'), true);
      return;
    }
    items = items.filter((i) => i.id !== id);
    draw(); toast(t('Listing removed.'));
  });
  draw();
}
