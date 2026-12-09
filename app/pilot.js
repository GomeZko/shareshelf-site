// Pilot dashboard markup, shared by the app (#/pilot) and the team page (admin.html).
import { t, locale } from './i18n.js?v=23';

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
