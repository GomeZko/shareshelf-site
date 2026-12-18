// ShareShelf team dashboard (admin.html): its own sign-in, separate from the app's session,
// so a shared team account never logs anyone out of their own app account.
// Who may see the numbers is decided by the database: pilot_stats() only answers
// accounts listed in public.team_members (see supabase/009_busy_dates_wanted_pilot.sql).
import { createClient } from 'https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2.119.0/+esm';
import { SUPABASE_URL, SUPABASE_ANON_KEY } from './config.js';
import { t, getLang, setLang } from './i18n.js?v=43';
import { statsHtml, mountTeamItems, mountWeekly, mountSources } from './pilot.js?v=43';

const sb = createClient(SUPABASE_URL, SUPABASE_ANON_KEY, { auth: { storageKey: 'ss-team-auth', persistSession: true } });
const view = document.getElementById('view');
const REFRESH_MS = 60000;
let timer = null;

function toast(msg, isError = false) {
  const el = document.getElementById('toast');
  el.textContent = msg; el.classList.toggle('error', isError); el.hidden = false;
  clearTimeout(toast.h); toast.h = setTimeout(() => { el.hidden = true; }, 3500);
}
function shell() {
  document.documentElement.lang = getLang();
  document.querySelectorAll('[data-i18n]').forEach((el) => { el.textContent = t(el.dataset.i18n); });
  document.getElementById('lang').value = getLang();
}

function renderLogin(message = '') {
  clearInterval(timer);
  view.innerHTML = `<section class="admin-login stack">
    <h1>${t('Team dashboard')}</h1>
    <p class="muted">${t('Sign in with the team account to see the pilot numbers.')}</p>
    ${message ? `<p class="note">${message}</p>` : ''}
    <form id="login" class="card stack">
      <label class="field">${t('Email')}<input id="email" type="email" autocomplete="username" required></label>
      <label class="field">${t('Password')}<input id="pw" type="password" autocomplete="current-password" required></label>
      <button class="btn block" id="go">${t('Sign in')}</button>
    </form>
  </section>`;
  document.getElementById('login').addEventListener('submit', async (e) => {
    e.preventDefault();
    const btn = document.getElementById('go'); btn.disabled = true;
    const { error } = await sb.auth.signInWithPassword({ email: document.getElementById('email').value.trim(), password: document.getElementById('pw').value });
    btn.disabled = false;
    if (error) { toast(t('Wrong email or password.'), true); return; }
    renderDashboard();
  });
}

async function renderDashboard() {
  view.innerHTML = `<div class="spread"><h1>${t('Pilot dashboard')}</h1><button class="btn secondary" id="out">${t('Sign out')}</button></div>
    <p class="muted stamp-time" id="when"></p>
    <button class="btn secondary" style="align-self:flex-start" onclick="document.getElementById('team-items').scrollIntoView({behavior:'smooth'})">${t('All listings')} ↓</button>
    <div id="weekly" class="stack"></div>
    <div id="sources" class="stack"></div>
    <div id="pilot" class="stack" aria-busy="true">${'<div class="card"><span class="skel line"></span></div>'.repeat(3)}</div>
    <section id="team-items" class="stack" style="margin-top:20px"></section>`;
  document.getElementById('out').onclick = async () => { await sb.auth.signOut(); renderLogin(); };
  const load = async () => {
    const { data, error } = await sb.rpc('pilot_stats');
    const box = document.getElementById('pilot'); if (!box) return;
    if (error) {
      if (/TEAM_ONLY/.test(error.message)) { await sb.auth.signOut(); renderLogin(t('This account is not on the team list.')); return; }
      if (/JWT|session/i.test(error.message)) { renderLogin(); return; }
      toast(t('Something went wrong. Please try again.'), true); return;
    }
    box.removeAttribute('aria-busy');
    box.innerHTML = statsHtml(data);
    const wk = document.getElementById('weekly'); if (wk) mountWeekly(sb, wk);
    const so = document.getElementById('sources'); if (so) mountSources(sb, so);
    document.getElementById('when').textContent = t('Updated {time}. Refreshes every minute.', { time: new Date().toLocaleTimeString(document.documentElement.lang, { hour: '2-digit', minute: '2-digit' }) });
  };
  await load();
  const itemsBox = document.getElementById('team-items');
  if (!itemsBox) return; // signed out meanwhile
  mountTeamItems(sb, itemsBox, toast);
  clearInterval(timer);
  timer = setInterval(() => { if (!document.hidden) load(); }, REFRESH_MS);
}

document.getElementById('lang').addEventListener('change', async (e) => {
  setLang(e.target.value); shell();
  const { data: { session } } = await sb.auth.getSession();
  session ? renderDashboard() : renderLogin();
});
shell();
const { data: { session } } = await sb.auth.getSession();
session ? renderDashboard() : renderLogin();
