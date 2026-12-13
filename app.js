// Congés Pharmacie — front-end (no build step).
// All permissions are enforced by the database (see supabase/schema.sql).
// This file only displays data and sends requests.

import { createClient } from 'https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2/+esm';
import { SUPABASE_URL, SUPABASE_KEY, PHARMACY_NAME, IDLE_MINUTES, SHARED_EMAIL } from './config.js';

// "op_alice" -> "boite+op_alice@gmail.com" ; a full email is used as-is (managers)
export function toEmail(login) {
  const id = String(login || '').trim().toLowerCase();
  if (id.includes('@')) return id;
  const [local, domain] = String(SHARED_EMAIL || '').toLowerCase().split('@');
  return `${local}+${id.replace(/[^a-z0-9._-]/g, '')}@${domain}`;
}

// Read invite / reset links BEFORE the client consumes the URL
const hashParams = new URLSearchParams(location.hash.slice(1));
const linkType = hashParams.get('type');                    // 'invite' | 'recovery' | null
const linkError = hashParams.get('error_description');

// "Trusted laptop" mode (managers' personal laptops only): the session is kept
// on disk, so the 6-digit code is typed once and never asked again on that laptop.
// Everywhere else (pharmacy PC): session ends when the browser closes.
const TRUST_KEY = 'congesTrustedDevice';
const trusted = localStorage.getItem(TRUST_KEY) === '1';

const sb = createClient(SUPABASE_URL, SUPABASE_KEY, {
  auth: {
    storage: trusted ? window.localStorage : window.sessionStorage,
    persistSession: true,
    autoRefreshToken: true,
    detectSessionInUrl: true,
    flowType: 'implicit',
  },
});

// ---------------------------------------------------------------- helpers
const $ = (s, r = document) => r.querySelector(s);
const app = $('#app');
const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const fmtDate = (d) => (d ? new Date(d + 'T12:00:00').toLocaleDateString('fr-FR', { day: '2-digit', month: '2-digit', year: 'numeric' }) : '');
const fmtDateTime = (t) => (t ? new Date(t).toLocaleString('fr-FR', { timeZone: 'Europe/Paris', day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' }) : '');
const num = (n) => (Math.round(Number(n || 0) * 100) / 100).toLocaleString('fr-FR');
const fmtDays = (n) => `${num(n)} j`;
const today = () => new Date().toLocaleDateString('sv-SE', { timeZone: 'Europe/Paris' }); // YYYY-MM-DD

const STATUS = { pending: ['En attente', 'warn'], approved: ['Validé', 'ok'], refused: ['Refusé', 'bad'], cancelled: ['Annulé', 'muted'] };
const TYPES = { conges_payes: 'Congés payés', sans_solde: 'Sans solde', autre: 'Autre absence' };
const badge = (s) => `<span class="badge ${STATUS[s][1]}">${STATUS[s][0]}</span>`;
const period = (r) => (r.start_date === r.end_date
  ? fmtDate(r.start_date) + (r.start_half ? ' (après-midi)' : r.end_half ? ' (matin)' : '')
  : `${fmtDate(r.start_date)}${r.start_half ? ' (après-midi)' : ''} → ${fmtDate(r.end_date)}${r.end_half ? ' (midi)' : ''}`);
const DOW = ['', 'Lun', 'Mar', 'Mer', 'Jeu', 'Ven', 'Sam'];
// Calendar colors: distinct, readable. Each person picks one (1x/year).
const PALETTE = ['#e53935', '#ff7f00', '#f0cc3a', '#7ccb9b', '#1f8a4c', '#26a69a', '#8fcde8', '#3f51b5',
  '#7d2ae8', '#b388f5', '#e57f7a', '#d81b60', '#795548', '#607d8b'];
const NO_COLOR = '#a7b6c2';
const textOn = (hex) => {
  const [r, g, b] = [1, 3, 5].map((i) => parseInt((hex || NO_COLOR).slice(i, i + 2), 16));
  return (0.299 * r + 0.587 * g + 0.114 * b) > 150 ? '#0c3149' : '#fff';
};

let toastTimer;
function toast(msg, bad = false) {
  const t = $('#toast');
  t.textContent = msg;
  t.className = 'show' + (bad ? ' bad' : '');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => (t.className = ''), bad ? 6000 : 3500);
}
const fail = (e) => toast(e?.message || String(e), true);

// Sign out THIS browser only (never the manager's other devices)
async function logout() {
  localStorage.removeItem(TRUST_KEY);
  await sb.auth.signOut({ scope: 'local' });
  if (trusted) location.reload();
}

function trustThisDevice() {
  for (let i = 0; i < sessionStorage.length; i++) {
    const k = sessionStorage.key(i);
    if (k.startsWith('sb-')) localStorage.setItem(k, sessionStorage.getItem(k));
  }
  localStorage.setItem(TRUST_KEY, '1');
  location.reload();
}

const TRUST_BOX = `
  <label class="note info" style="display:block;color:var(--ink)">
    <input type="checkbox" name="trust"> <b>Mon ordinateur personnel</b> : ne plus demander de code sur cet ordinateur.
    <span class="small muted" style="display:block;margin-top:4px">Jamais sur l’ordinateur de la pharmacie.</span>
  </label>`;

// Run a Supabase call, show error, return data (or null)
async function q(promise) {
  const { data, error } = await promise;
  if (error) { fail(error); return null; }
  return data;
}

// ---------------------------------------------------------------- state
let me = null;          // { id, full_name, role, active }
let isAdmin = false;
let tab = 'mine';
let idleTimer = null;

// ---------------------------------------------------------------- auth screens
function showLogin(message = '') {
  stopIdleTimer();
  document.title = `Congés — ${PHARMACY_NAME}`;
  app.innerHTML = `
    <div class="card narrow">
      <h1>Congés — ${esc(PHARMACY_NAME)}</h1>
      ${message ? `<div class="note">${esc(message)}</div>` : ''}
      <form id="login">
        <label>Identifiant (ex. op_alice) ou e-mail<input type="text" name="email" required autocomplete="username" autocapitalize="none" spellcheck="false"></label>
        <label>Mot de passe<input type="password" name="password" required autocomplete="current-password"></label>
        <button type="submit">Se connecter</button>
      </form>
      <button class="link" id="forgot">Mot de passe oublié ?</button>
    </div>`;
  $('#login').onsubmit = async (e) => {
    e.preventDefault();
    const f = new FormData(e.target);
    const btn = e.target.querySelector('button'); btn.disabled = true;
    const { error } = await sb.auth.signInWithPassword({ email: toEmail(f.get('email')), password: f.get('password') });
    btn.disabled = false;
    if (error) return toast('Identifiant ou mot de passe incorrect.', true);
    afterLogin();
  };
  $('#forgot').onclick = async () => {
    const email = $('#login [name=email]').value.trim();
    if (!email) return toast('Saisissez d’abord votre identifiant ou e-mail.', true);
    if (!email.includes('@')) return toast('Mot de passe oublié : demandez à un responsable de le réinitialiser.', true);
    await sb.auth.resetPasswordForEmail(email, { redirectTo: location.origin + location.pathname });
    toast('Si ce compte existe, un e-mail de réinitialisation a été envoyé.');
  };
}

function showSetPassword(title) {
  app.innerHTML = `
    <div class="card narrow">
      <h1>${esc(title)}</h1>
      <p class="muted small">12 caractères minimum. Une phrase facile à retenir fonctionne bien.</p>
      <form id="pw">
        <label>Nouveau mot de passe<input type="password" name="p1" minlength="12" required autocomplete="new-password"></label>
        <label>Confirmer<input type="password" name="p2" minlength="12" required autocomplete="new-password"></label>
        <button type="submit">Enregistrer</button>
      </form>
    </div>`;
  $('#pw').onsubmit = async (e) => {
    e.preventDefault();
    const f = new FormData(e.target);
    if (f.get('p1') !== f.get('p2')) return toast('Les deux mots de passe sont différents.', true);
    const { error } = await sb.auth.updateUser({ password: f.get('p1') });
    if (error) return fail(error);
    toast('Mot de passe enregistré.');
    afterLogin();
  };
}

async function showMfaVerify() {
  const lf = await q(sb.auth.mfa.listFactors());
  const factor = lf?.totp?.find((f) => f.status === 'verified');
  if (!factor) return showMfaEnroll();
  app.innerHTML = `
    <div class="card narrow">
      <h1>Double authentification</h1>
      <p class="muted">Ouvrez votre application d’authentification et saisissez le code à 6 chiffres.</p>
      <form id="mfa">
        <label>Code<input name="code" inputmode="numeric" pattern="[0-9]{6}" maxlength="6" required autocomplete="one-time-code" autofocus></label>
        ${TRUST_BOX}
        <button type="submit">Valider</button>
      </form>
      <button class="link" id="out">Se déconnecter</button>
    </div>`;
  $('#out').onclick = logout;
  $('#mfa').onsubmit = async (e) => {
    e.preventDefault();
    const code = new FormData(e.target).get('code').trim();
    const { error } = await sb.auth.mfa.challengeAndVerify({ factorId: factor.id, code });
    if (error) return toast('Code incorrect ou expiré.', true);
    if (e.target.trust.checked) return trustThisDevice();
    afterLogin();
  };
}

async function showMfaEnroll() {
  // Remove half-finished enrolments first
  const lf = await q(sb.auth.mfa.listFactors());
  for (const f of (lf?.all || []).filter((f) => f.status === 'unverified')) {
    await sb.auth.mfa.unenroll({ factorId: f.id });
  }
  const data = await q(sb.auth.mfa.enroll({ factorType: 'totp', friendlyName: `Téléphone ${new Date().toISOString().slice(0, 16)}` }));
  if (!data) return;
  app.innerHTML = `
    <div class="card narrow">
      <h1>Activer la double authentification</h1>
      <p>Obligatoire pour les comptes responsables. Une seule fois :</p>
      <ol>
        <li>Installez <b>Google Authenticator</b> ou <b>Microsoft Authenticator</b> sur votre téléphone.</li>
        <li>Dans l’application : « + » puis scannez ce QR code.</li>
        <li>Saisissez ci-dessous le code à 6 chiffres affiché.</li>
      </ol>
      <img class="qr" alt="QR code" src="${esc(data.totp.qr_code)}">
      <p class="small muted">Impossible de scanner ? Clé : <code class="secret">${esc(data.totp.secret)}</code></p>
      <form id="mfa">
        <label>Code<input name="code" inputmode="numeric" pattern="[0-9]{6}" maxlength="6" required autocomplete="one-time-code"></label>
        ${TRUST_BOX}
        <button type="submit">Activer</button>
      </form>
      <button class="link" id="out">Se déconnecter</button>
    </div>`;
  $('#out').onclick = logout;
  $('#mfa').onsubmit = async (e) => {
    e.preventDefault();
    const code = new FormData(e.target).get('code').trim();
    const { error } = await sb.auth.mfa.challengeAndVerify({ factorId: data.id, code });
    if (error) return toast('Code incorrect. Réessayez avec le nouveau code.', true);
    toast('Double authentification activée.');
    if (e.target.trust.checked) return trustThisDevice();
    afterLogin();
  };
}

async function afterLogin() {
  const rows = await q(sb.rpc('my_profile'));
  if (!rows) return;
  me = rows[0];
  if (!me) return showLogin('Profil introuvable. Contactez un responsable.');
  if (!me.active) {
    app.innerHTML = `<div class="card narrow"><h1>Compte en attente</h1>
      <p>Votre compte doit être activé par un responsable de la pharmacie.</p>
      <button class="secondary" id="out">Se déconnecter</button></div>`;
    $('#out').onclick = logout;
    return;
  }
  if (me.role === 'admin') {
    const aal = await q(sb.auth.mfa.getAuthenticatorAssuranceLevel());
    if (!aal) return;
    if (aal.currentLevel !== 'aal2') return aal.nextLevel === 'aal2' ? showMfaVerify() : showMfaEnroll();
  }
  isAdmin = me.role === 'admin';
  tab = isAdmin ? 'pending' : 'mine';
  startIdleTimer();
  render();
}

// ---------------------------------------------------------------- idle logout
let idleActive = false;
function resetIdle() {
  if (!idleActive) return;
  clearTimeout(idleTimer);
  idleTimer = setTimeout(async () => {
    idleActive = false;
    await sb.auth.signOut({ scope: 'local' });
    showLogin(`Déconnecté après ${IDLE_MINUTES} minutes d’inactivité.`);
  }, IDLE_MINUTES * 60 * 1000);
}
['click', 'keydown', 'mousemove', 'touchstart', 'scroll'].forEach((ev) => window.addEventListener(ev, resetIdle, { passive: true }));
function startIdleTimer() { if (trusted) return; idleActive = true; resetIdle(); }
function stopIdleTimer() { idleActive = false; clearTimeout(idleTimer); }

// ---------------------------------------------------------------- main layout
const TABS = [
  ['mine', 'Mes congés', false],
  ['calendar', 'Calendrier', false],
  ['pending', 'À valider', true],
  ['team', 'Équipe & soldes', true],
  ['history', 'Historique', true],
  ['settings', 'Paramètres', true],
  ['journal', 'Journal', true],
];

async function render() {
  app.innerHTML = `
    <header class="top">
      <h1>Congés — ${esc(PHARMACY_NAME)}</h1>
      <div class="actions"><span class="who">${esc(me.full_name)}${isAdmin ? ' · responsable' : ''}${trusted ? ' · ordinateur de confiance' : ''}</span>
        <button class="secondary sm" id="chpw">Mot de passe</button>
        <button class="secondary sm" id="logout">Déconnexion</button></div>
    </header>
    <nav class="tabs">${TABS.filter(([, , adm]) => !adm || isAdmin)
      .map(([k, label]) => `<button data-tab="${k}" class="${k === tab ? 'active' : ''}">${label}${k === 'pending' ? '<span id="pcount"></span>' : ''}</button>`).join('')}</nav>
    <section id="content"><p class="muted">Chargement…</p></section>`;
  $('#logout').onclick = logout;
  $('#chpw').onclick = () => showSetPassword('Changer mon mot de passe');
  app.querySelectorAll('nav.tabs button').forEach((b) => (b.onclick = () => { tab = b.dataset.tab; render(); }));
  if (isAdmin) refreshPendingCount();
  const el = $('#content');
  try {
    await ({ mine: tabMine, calendar: tabCalendar, pending: tabPending, team: tabTeam, history: tabHistory, settings: tabSettings, journal: tabJournal }[tab])(el);
  } catch (e) { fail(e); }
}

async function refreshPendingCount() {
  const { count } = await sb.from('leave_requests').select('id', { count: 'exact', head: true }).eq('status', 'pending').neq('employee_id', me.id);
  const s = $('#pcount');
  if (s) s.innerHTML = count ? `<span class="count">${count}</span>` : '';
}

async function peopleMap() {
  const ppl = (await q(sb.rpc('people'))) || [];
  return Object.fromEntries(ppl.map((p) => [p.id, p.full_name]));
}

// ---------------------------------------------------------------- tab: my leave
async function tabMine(el) {
  const [bal, reqs] = await Promise.all([
    q(sb.rpc('get_balances')),
    q(sb.from('leave_requests').select('*').eq('employee_id', me.id).order('requested_at', { ascending: false })),
  ]);
  const b = (bal || []).find((x) => x.employee_id === me.id) || {};
  const earned = Number(b.accrued || 0) + Number(b.adjustments || 0);

  // Demi-journée et ligne « décomptés / solde » mises en commentaire (inactives) pour les OP 2 à 5 (non responsables).
  // Pour la réactiver pour tous : const actif = true;
  const actif = isAdmin;
  const debut = actif ? '' : '<!--', fin = actif ? '' : '-->';

  el.innerHTML = `
    <div class="stats">
      <div class="stat"><div class="k">Acquis</div><div class="v">${fmtDays(earned)}</div></div>
      <div class="stat"><div class="k">Validés (pris ou prévus)</div><div class="v">${fmtDays(b.taken)}</div></div>
      <div class="stat"><div class="k">En attente</div><div class="v">${fmtDays(b.pending)}</div></div>
      <div class="stat main ${b.available < 0 ? 'neg' : ''}"><div class="k">Disponible</div><div class="v">${fmtDays(b.available)}</div></div>
    </div>

    <div class="card">
      <h2 style="margin-top:0">Nouvelle demande</h2>
      <form id="newreq">
        <div class="row">
          <label>Du<input type="date" name="start_date" required min="${today()}">
            ${debut}<select name="start_half"><option value="0">dès le matin</option><option value="1">à partir de l’après-midi</option></select>${fin}</label>
          <label>Au (inclus)<input type="date" name="end_date" required min="${today()}">
            ${debut}<select name="end_half"><option value="0">jusqu’au soir</option><option value="1">jusqu’à midi</option></select>${fin}</label>
          <label>Type<select name="leave_type">${Object.entries(TYPES).map(([k, v]) => `<option value="${k}">${v}</option>`).join('')}</select></label>
        </div>
        ${debut}<p class="small muted">Demi-journée : même date « Du » et « Au », puis « jusqu’à midi » (matin) ou « à partir de l’après-midi ».</p>${fin}
        ${debut}<div class="preview" id="preview"></div>${fin}
        <button type="submit">Envoyer la demande</button>
      </form>
    </div>

    <h2>Mes demandes</h2>
    ${(reqs || []).length ? `<div class="tablewrap"><table>
      <thead><tr><th>Demandé le</th><th>Période</th><th>Type</th><th class="num">Jours</th><th>Statut</th><th></th></tr></thead>
      <tbody>${reqs.map((r) => `<tr>
        <td>${fmtDateTime(r.requested_at)}</td><td>${period(r)}</td><td>${TYPES[r.leave_type]}</td>
        <td class="num">${num(r.days)}</td>
        <td>${badge(r.status)}${r.decided_at && r.status !== 'pending' ? `<div class="small muted">le ${fmtDate(r.decided_at.slice(0, 10))}</div>` : ''}
            ${r.decision_note ? `<div class="small">« ${esc(r.decision_note)} »</div>` : ''}</td>
        <td>${r.status === 'pending' ? `<button class="danger sm" data-cancel="${r.id}">Annuler</button>` : ''}</td>
      </tr>`).join('')}</tbody></table></div>` : '<p class="muted">Aucune demande pour l’instant.</p>'}`;

  const form = $('#newreq', el);
  const updatePreview = async () => {
    const s = form.start_date.value, e = form.end_date.value, p = $('#preview', el) || {}; // {} quand la ligne est en commentaire
    if (s && !e) form.end_date.value = s;
    if (form.end_date.value) form.end_date.min = s || today();
    if (!s || !form.end_date.value) return (p.textContent = '');
    if (form.end_date.value < s) return (p.textContent = 'La date de fin est avant la date de début.');
    const sh = form.start_half?.value === '1', eh = form.end_half?.value === '1';
    if (s === form.end_date.value && sh && eh) return (p.textContent = 'Choisissez soit le matin, soit l’après-midi.');
    const days = await q(sb.rpc('count_leave_days', { p_start: s, p_end: form.end_date.value, p_start_half: sh, p_end_half: eh }));
    if (days === null) return;
    // Texte « jours décomptés / repos » : affiché seulement pour les responsables (OP 6 et 7)
    let txt = isAdmin ? `= ${fmtDays(days)} décomptés (dimanches, jours fériés et jours de repos exclus)` : '';
    if (form.leave_type.value === 'conges_payes' && Number(days) > Number(b.available || 0)) {
      txt += `${txt ? ' — ' : ''}attention : dépasse votre solde disponible (${fmtDays(b.available)})`;
    }
    p.textContent = txt;
  };
  form.start_date.onchange = updatePreview;
  form.end_date.onchange = updatePreview;
  form.leave_type.onchange = updatePreview;
  if (form.start_half) form.start_half.onchange = updatePreview;
  if (form.end_half) form.end_half.onchange = updatePreview;

  form.onsubmit = async (e) => {
    e.preventDefault();
    const f = new FormData(form);
    const btn = form.querySelector('button'); btn.disabled = true;
    const row = await q(sb.from('leave_requests').insert({
      start_date: f.get('start_date'), end_date: f.get('end_date'),
      start_half: f.get('start_half') === '1', end_half: f.get('end_half') === '1',
      leave_type: f.get('leave_type'),
    }).select().single());
    btn.disabled = false;
    if (!row) return;
    toast(`Demande enregistrée le ${fmtDateTime(row.requested_at)} (${fmtDays(row.days)}).`);
    render();
  };

  el.querySelectorAll('[data-cancel]').forEach((btn) => (btn.onclick = async () => {
    btn.disabled = true;
    const rows = await q(sb.from('leave_requests').update({ status: 'cancelled' }).eq('id', btn.dataset.cancel).select());
    if (rows && rows.length) { toast('Demande annulée.'); render(); } else btn.disabled = false;
  }));
}

// ---------------------------------------------------------------- tab: calendar
const iso = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
function easter(y) {
  const a = y % 19, b = Math.floor(y / 100), c = y % 100, d = Math.floor(b / 4), e = b % 4, f = Math.floor((b + 8) / 25),
    g = Math.floor((b - f + 1) / 3), h = (19 * a + b - d - g + 15) % 30, i = Math.floor(c / 4), k = c % 4,
    l = (32 + 2 * e + 2 * i - h - k) % 7, m = Math.floor((a + 11 * h + 22 * l) / 451),
    n = h + l - 7 * m + 114;
  return new Date(y, Math.floor(n / 31) - 1, (n % 31) + 1, 12);
}
function holidays(y) {
  const e = easter(y), plus = (n) => iso(new Date(e.getFullYear(), e.getMonth(), e.getDate() + n, 12));
  return { [`${y}-01-01`]: 'Jour de l’an', [plus(1)]: 'Lundi de Pâques', [`${y}-05-01`]: 'Fête du travail', [`${y}-05-08`]: '8 mai',
    [plus(39)]: 'Ascension', [plus(50)]: 'Lundi de Pentecôte', [`${y}-07-14`]: '14 juillet', [`${y}-08-15`]: 'Assomption',
    [`${y}-11-01`]: 'Toussaint', [`${y}-11-11`]: '11 novembre', [`${y}-12-25`]: 'Noël' };
}

let calMonth = null; // Date, 1st of displayed month

async function tabCalendar(el) {
  if (!calMonth) { const n = new Date(); calMonth = new Date(n.getFullYear(), n.getMonth(), 1, 12); }
  const first = calMonth;
  const gridStart = new Date(first); gridStart.setDate(1 - ((first.getDay() + 6) % 7));
  const last = new Date(first.getFullYear(), first.getMonth() + 1, 0, 12);
  const gridEnd = new Date(last); gridEnd.setDate(last.getDate() + (6 - ((last.getDay() + 6) % 7)));

  const [events, people, taken] = await Promise.all([
    q(sb.rpc('calendar_events', { p_from: iso(gridStart), p_to: iso(gridEnd) })),
    q(sb.rpc('calendar_people')),
    q(sb.rpc('taken_colors')),
  ]);
  const hol = { ...holidays(gridStart.getFullYear()), ...holidays(gridEnd.getFullYear()) };
  const todayIso = today();

  let cells = '';
  for (let d = new Date(gridStart); d <= gridEnd; d.setDate(d.getDate() + 1)) {
    const k = iso(d), out = d.getMonth() !== first.getMonth(), sun = d.getDay() === 0, sat = d.getDay() === 6;
    const chips = (events || []).filter((ev) => ev.start_date <= k && ev.end_date >= k).map((ev) => {
      const half = (k === ev.start_date && ev.start_half) ? ' · a-m' : (k === ev.end_date && ev.end_half) ? ' · matin' : '';
      const c = ev.color || NO_COLOR;
      return ev.status === 'pending'
        ? `<i class="chip pending" style="border-color:${esc(c)}" title="En attente">${esc(ev.full_name)}${half} ?</i>`
        : `<i class="chip" style="background:${esc(c)};color:${textOn(c)}">${esc(ev.full_name)}${half}</i>`;
    }).join('');
    cells += `<div class="day${out ? ' out' : ''}${sun || hol[k] ? ' off' : sat ? ' sat' : ''}${k === todayIso ? ' today' : ''}">
      <b>${d.getDate()}</b>${hol[k] ? `<span class="hol">${esc(hol[k])}</span>` : ''}${sun || hol[k] ? '' : chips}</div>`;
  }

  const lastChange = me.color_changed_at ? new Date(me.color_changed_at) : null;
  const nextChange = lastChange ? new Date(lastChange.getTime() + 365 * 864e5) : null;
  const locked = me.color && nextChange && nextChange > new Date();
  const takenSet = new Set((taken || []).map((t) => t.color));

  el.innerHTML = `
    <div class="card cal-card">
      <div class="cal-head">
        <button class="secondary sm" id="prev" aria-label="Mois précédent">◀</button>
        <h2>${esc(first.toLocaleDateString('fr-FR', { month: 'long', year: 'numeric' }))}</h2>
        <button class="secondary sm" id="next" aria-label="Mois suivant">▶</button>
        <button class="link" id="now">Aujourd’hui</button>
      </div>
      <div class="cal">${['Lun', 'Mar', 'Mer', 'Jeu', 'Ven', 'Sam', 'Dim'].map((x) => `<span class="dow">${x}</span>`).join('')}${cells}</div>
      <div class="legend">${(people || []).map((p) => `<span style="background:${esc(p.color || NO_COLOR)};color:${textOn(p.color)}">${esc(p.full_name)}</span>`).join('')}
        <span class="pending-l">Prénom ? = en attente</span></div>
    </div>

    <div class="card">
      <h2 style="margin-top:0">Ma couleur</h2>
      <p class="small muted">${locked
        ? `Modifiable une fois par an. Prochain changement possible le <b>${nextChange.toLocaleDateString('fr-FR')}</b>.`
        : 'Choisissez votre couleur pour le calendrier. <b>Attention : modifiable une seule fois par an.</b>'}</p>
      <div class="swatches">${PALETTE.map((c) => {
        const mine = c === me.color, isTaken = takenSet.has(c);
        return `<button class="swatch${mine ? ' mine' : ''}" data-color="${c}" style="background:${c}"
          ${locked || isTaken || mine ? 'disabled' : ''} title="${isTaken ? 'Déjà prise' : mine ? 'Votre couleur' : 'Choisir'}">${isTaken ? '×' : mine ? '✓' : ''}</button>`;
      }).join('')}</div>
      <div id="colorConfirm"></div>
    </div>`;

  $('#prev', el).onclick = () => { calMonth = new Date(first.getFullYear(), first.getMonth() - 1, 1, 12); render(); };
  $('#next', el).onclick = () => { calMonth = new Date(first.getFullYear(), first.getMonth() + 1, 1, 12); render(); };
  $('#now', el).onclick = () => { calMonth = null; render(); };

  el.querySelectorAll('.swatch:not([disabled])').forEach((btn) => (btn.onclick = () => {
    const c = btn.dataset.color;
    $('#colorConfirm', el).innerHTML = `<div class="note actions" style="margin-top:12px">
      <span class="swatch" style="background:${c};width:28px;height:28px"></span>
      <span style="flex:1">Garder cette couleur pendant 1 an ?</span>
      <button class="sm" id="okColor">Oui, valider</button><button class="secondary sm" id="noColor">Annuler</button></div>`;
    $('#noColor', el).onclick = () => ($('#colorConfirm', el).innerHTML = '');
    $('#okColor', el).onclick = async () => {
      const at = await q(sb.rpc('set_my_color', { p_color: c }));
      if (!at) return;
      me.color = c; me.color_changed_at = at;
      toast('Couleur enregistrée.');
      render();
    };
  }));
}

// ---------------------------------------------------------------- tab: to approve (admin)
async function tabPending(el) {
  const [reqs, bal, names, approved] = await Promise.all([
    q(sb.from('leave_requests').select('*').eq('status', 'pending').order('requested_at', { ascending: true })),
    q(sb.rpc('get_balances')),
    peopleMap(),
    q(sb.from('leave_requests').select('employee_id,start_date,end_date,start_half,end_half').eq('status', 'approved').gte('end_date', today())),
  ]);
  if (!reqs) return;
  const balOf = Object.fromEntries((bal || []).map((b) => [b.employee_id, b]));

  el.innerHTML = `<p class="muted">Classées par date de demande (la plus ancienne d’abord).</p>` + (reqs.length ? reqs.map((r) => {
    const own = r.employee_id === me.id;
    const b = balOf[r.employee_id] || {};
    const overlap = (approved || []).filter((a) => a.employee_id !== r.employee_id && a.start_date <= r.end_date && a.end_date >= r.start_date);
    return `<div class="req">
      <div class="head"><span>${esc(names[r.employee_id] || '?')} — ${period(r)}</span><span>${fmtDays(r.days)} · ${TYPES[r.leave_type]}</span></div>
      <div class="meta">Demandé le ${fmtDateTime(r.requested_at)}${r.requested_by && r.requested_by !== r.employee_id ? ` (saisi par ${esc(names[r.requested_by] || '?')})` : ''}</div>
      ${r.leave_type === 'conges_payes' ? `<div class="small ${b.available < 0 ? 'note bad' : 'muted'}">Solde restant si validé : ${fmtDays(b.available)}</div>` : ''}
      ${overlap.length ? `<div class="note">Déjà absent(s) sur cette période : ${overlap.map((a) => `${esc(names[a.employee_id] || '?')} (${period(a)})`).join(', ')}</div>` : ''}
      ${own ? '<div class="note info">Votre propre demande : elle doit être validée par l’autre responsable.</div>' : `
      <div class="actions" style="margin-top:10px">
        <input data-note="${r.id}" placeholder="Note pour le salarié (facultatif)" maxlength="500" style="flex:1;min-width:200px;margin:0">
        <button class="sm" data-decide="approved" data-id="${r.id}">Valider</button>
        <button class="danger sm" data-decide="refused" data-id="${r.id}">Refuser</button>
      </div>`}
    </div>`;
  }).join('') : '<p>Aucune demande en attente. ✔</p>');

  el.querySelectorAll('[data-decide]').forEach((btn) => (btn.onclick = async () => {
    const id = btn.dataset.id;
    const note = el.querySelector(`[data-note="${id}"]`).value.trim() || null;
    btn.disabled = true;
    const rows = await q(sb.from('leave_requests').update({ status: btn.dataset.decide, decision_note: note }).eq('id', id).select());
    if (rows && rows.length) { toast(btn.dataset.decide === 'approved' ? 'Demande validée.' : 'Demande refusée.'); render(); }
    else { btn.disabled = false; if (rows) toast('Action refusée. Reconnectez-vous.', true); }
  }));
}

// ---------------------------------------------------------------- tab: team & balances (admin)
async function tabTeam(el, openId = null) {
  const [bal0, profs] = await Promise.all([q(sb.rpc('get_balances')), q(sb.from('profiles').select('id,rest_days,color'))]);
  const pmap = Object.fromEntries((profs || []).map((p) => [p.id, p]));
  const bal = (bal0 || []).map((b) => ({ ...b, rest_days: pmap[b.employee_id]?.rest_days || [], color: pmap[b.employee_id]?.color }));
  el.innerHTML = `
    <div class="note info small">Nouveau salarié : la personne qui gère l’outil crée son compte (identifiant <code>op_prenom</code>).
      Il apparaît ici comme <b>inactif</b> : cliquez « Gérer », cochez « Actif » et ses jours de repos.</div>
    <div class="tablewrap"><table>
      <thead><tr><th>Nom</th><th>Statut</th><th>Repos</th><th class="num">Acquis</th><th class="num">Ajust.</th><th class="num">Validés</th><th class="num">En attente</th><th class="num">Disponible</th><th></th></tr></thead>
      <tbody>${bal.map((b) => `<tr>
        <td><span class="dot" style="background:${esc(b.color || NO_COLOR)}"></span>${esc(b.full_name)}${b.role === 'admin' ? ' <span class="badge muted">responsable</span>' : ''}</td>
        <td>${b.active ? '<span class="badge ok">Actif</span>' : '<span class="badge bad">Inactif</span>'}</td>
        <td class="small">${b.rest_days.length ? b.rest_days.map((d) => DOW[d]).join(', ') : '—'}</td>
        <td class="num">${num(b.accrued)}</td><td class="num">${num(b.adjustments)}</td><td class="num">${num(b.taken)}</td>
        <td class="num">${num(b.pending)}</td><td class="num"><b>${num(b.available)}</b></td>
        <td><button class="secondary sm" data-manage="${b.employee_id}">Gérer</button></td></tr>`).join('')}</tbody>
    </table></div>
    <div id="manage"></div>`;
  el.querySelectorAll('[data-manage]').forEach((btn) => (btn.onclick = () => manage(el, bal.find((b) => b.employee_id === btn.dataset.manage))));
  if (openId) { const b = bal.find((x) => x.employee_id === openId); if (b) manage(el, b); }
}

async function manage(el, b) {
  const self = b.employee_id === me.id;
  const [adj, names] = await Promise.all([
    q(sb.from('balance_adjustments').select('*').eq('employee_id', b.employee_id).order('created_at', { ascending: false })),
    peopleMap(),
  ]);
  const box = $('#manage', el);
  box.innerHTML = `
    <div class="card" style="margin-top:16px">
      <h2 style="margin-top:0">${esc(b.full_name)}</h2>
      <form id="prof">
        <div class="row">
          <label>Nom affiché<input name="full_name" value="${esc(b.full_name)}" maxlength="100" required></label>
          <label>Date d’entrée<input type="date" name="start_date" value="${esc(b.start_date || '')}"></label>
          <label>Rôle<select name="role" ${self ? 'disabled' : ''}>
            <option value="employee" ${b.role === 'employee' ? 'selected' : ''}>Salarié</option>
            <option value="admin" ${b.role === 'admin' ? 'selected' : ''}>Responsable</option></select></label>
          <label style="padding-top:28px"><input type="checkbox" name="active" ${b.active ? 'checked' : ''} ${self ? 'disabled' : ''}>Actif</label>
        </div>
        <fieldset class="restdays" ${self ? 'disabled' : ''}><legend>Jour(s) de repos hebdomadaire — jamais décomptés${self ? ' (réglés par l’autre responsable)' : ''}</legend>
          ${[1, 2, 3, 4, 5, 6].map((d) => `<label><input type="checkbox" name="rest" value="${d}" ${b.rest_days.includes(d) ? 'checked' : ''}>${DOW[d]}</label>`).join('')}
          <span class="small muted">Le dimanche n’est jamais décompté.</span>
        </fieldset>
        <button type="submit">Enregistrer</button>
      </form>

      <h2>Ajuster le solde</h2>
      ${self ? '<p class="muted">Votre propre solde doit être ajusté par l’autre responsable.</p>' : `
      <p class="small muted">Ex. : solde de départ (jours déjà acquis avant l’outil), correction, report. Nombre négatif pour retirer.</p>
      <form id="adj"><div class="row">
        <label>Jours (+/−)<input type="number" name="days" step="0.5" required></label>
        <label style="grid-column:span 2">Motif<input name="reason" maxlength="300" required placeholder="Solde au démarrage de l’outil"></label>
      </div><button type="submit">Ajouter l’ajustement</button></form>`}
      ${(adj || []).length ? `<div class="tablewrap" style="margin-top:12px"><table>
        <thead><tr><th>Date</th><th class="num">Jours</th><th>Motif</th><th>Par</th></tr></thead>
        <tbody>${adj.map((a) => `<tr><td>${fmtDateTime(a.created_at)}</td><td class="num">${num(a.days)}</td><td>${esc(a.reason)}</td><td>${esc(names[a.created_by] || '—')}</td></tr>`).join('')}</tbody>
      </table></div>` : ''}
    </div>`;
  box.scrollIntoView({ behavior: 'smooth', block: 'start' });

  $('#prof', box).onsubmit = async (e) => {
    e.preventDefault();
    const f = e.target;
    const patch = { full_name: f.full_name.value.trim(), start_date: f.start_date.value || null };
    if (!self) {
      patch.role = f.role.value; patch.active = f.active.checked;
      patch.rest_days = [...f.querySelectorAll('[name=rest]:checked')].map((c) => Number(c.value));
    }
    const rows = await q(sb.from('profiles').update(patch).eq('id', b.employee_id).select());
    if (rows && rows.length) { toast('Profil enregistré.'); tabTeam(el, b.employee_id); }
  };
  const adjForm = $('#adj', box);
  if (adjForm) adjForm.onsubmit = async (e) => {
    e.preventDefault();
    const f = e.target;
    const rows = await q(sb.from('balance_adjustments').insert({ employee_id: b.employee_id, days: Number(f.days.value), reason: f.reason.value.trim() }).select());
    if (rows) { toast('Ajustement enregistré.'); tabTeam(el, b.employee_id); }
  };
}

// ---------------------------------------------------------------- tab: history (admin)
async function tabHistory(el) {
  const [reqs, names] = await Promise.all([
    q(sb.from('leave_requests').select('*').order('requested_at', { ascending: false }).limit(1000)),
    peopleMap(),
  ]);
  if (!reqs) return;
  el.innerHTML = `
    <div class="actions" style="margin-bottom:12px">
      <select id="fp" style="width:auto;margin:0"><option value="">Tout le monde</option>
        ${Object.entries(names).map(([id, n]) => `<option value="${id}">${esc(n)}</option>`).join('')}</select>
      <select id="fs" style="width:auto;margin:0"><option value="">Tous statuts</option>
        ${Object.entries(STATUS).map(([k, [l]]) => `<option value="${k}">${l}</option>`).join('')}</select>
      <button class="secondary sm" id="csv">Exporter (Excel / CSV)</button>
    </div>
    <div id="hist"></div>`;

  const filtered = () => reqs.filter((r) => (!$('#fp').value || r.employee_id === $('#fp').value) && (!$('#fs').value || r.status === $('#fs').value));
  const draw = () => {
    const list = filtered();
    $('#hist').innerHTML = list.length ? `<div class="tablewrap"><table>
      <thead><tr><th>Salarié</th><th>Demandé le</th><th>Période</th><th>Type</th><th class="num">Jours</th><th>Statut</th><th>Décision</th><th></th></tr></thead>
      <tbody>${list.map((r) => `<tr>
        <td>${esc(names[r.employee_id] || '?')}</td><td>${fmtDateTime(r.requested_at)}</td><td>${period(r)}</td>
        <td>${TYPES[r.leave_type]}</td>
        <td class="num">${num(r.days)}</td><td>${badge(r.status)}</td>
        <td class="small">${r.decided_by ? `${esc(names[r.decided_by] || '?')}<br>${fmtDateTime(r.decided_at)}` : ''}${r.decision_note ? `<br>« ${esc(r.decision_note)} »` : ''}</td>
        <td>${r.status === 'approved' && r.employee_id !== me.id ? `<button class="danger sm" data-revoke="${r.id}">Annuler</button>` : ''}</td>
      </tr>`).join('')}</tbody></table></div>` : '<p class="muted">Aucune demande.</p>';
    $('#hist').querySelectorAll('[data-revoke]').forEach((btn) => (btn.onclick = async () => {
      btn.disabled = true;
      const rows = await q(sb.from('leave_requests').update({ status: 'cancelled' }).eq('id', btn.dataset.revoke).select());
      if (rows && rows.length) { toast('Congé annulé, jours recrédités.'); render(); } else btn.disabled = false;
    }));
  };
  $('#fp').onchange = draw; $('#fs').onchange = draw;
  $('#csv').onclick = () => {
    const cell = (v) => `"${String(v ?? '').replace(/"/g, '""')}"`;
    const lines = [['Salarié', 'Demandé le', 'Du', 'Au', 'Type', 'Jours', 'Statut', 'Décidé par', 'Décidé le', 'Note'].map(cell).join(';')];
    for (const r of filtered()) {
      lines.push([names[r.employee_id], fmtDateTime(r.requested_at), fmtDate(r.start_date) + (r.start_half ? ' après-midi' : ''), fmtDate(r.end_date) + (r.end_half ? ' midi' : ''), TYPES[r.leave_type],
        num(r.days), STATUS[r.status][0], names[r.decided_by] || '', fmtDateTime(r.decided_at), r.decision_note || ''].map(cell).join(';'));
    }
    const blob = new Blob(['﻿' + lines.join('\r\n')], { type: 'text/csv;charset=utf-8' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob); a.download = `conges-${today()}.csv`; a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  };
  draw();
}

// ---------------------------------------------------------------- tab: settings (admin)
async function tabSettings(el) {
  const s = await q(sb.from('settings').select('*').eq('id', 1).single());
  if (!s) return;
  el.innerHTML = `
    <div class="card">
      <div class="note">À régler <b>une seule fois</b> au démarrage : changer ces valeurs recalcule les soldes de tout le monde.</div>
      <form id="set">
        <label>Mode de décompte
          <select name="mode">
            <option value="ouvrables" ${s.count_saturdays ? 'selected' : ''}>Jours ouvrables — samedi compté, 2,5 j/mois (30 j/an)</option>
            <option value="ouvres" ${!s.count_saturdays ? 'selected' : ''}>Jours ouvrés — lundi→vendredi, 2,08 j/mois (25 j/an)</option>
          </select></label>
        <label>Jours acquis par mois<input type="number" name="dpm" step="0.001" min="0" max="5" value="${esc(s.days_per_month)}"></label>
        <label style="color:var(--ink)"><input type="checkbox" name="sathalf" ${s.saturday_half ? 'checked' : ''}>Le samedi est une demi-journée (matin) : un samedi de congé compte 0,5 j</label>
        <label>Début du suivi (les mois complets depuis cette date sont crédités)<input type="date" name="start" value="${esc(s.tracking_start)}" required></label>
        <p class="small muted">Les jours acquis avant cette date se saisissent par salarié dans « Équipe & soldes » → « Ajuster le solde ».
          Dimanches et jours fériés ne sont jamais décomptés.</p>
        <button type="submit">Enregistrer</button>
      </form>
      <p class="small muted">Dernière modification : ${fmtDateTime(s.updated_at)}</p>
    </div>`;
  const f = $('#set', el);
  f.mode.onchange = () => (f.dpm.value = f.mode.value === 'ouvrables' ? '2.5' : '2.083');
  f.onsubmit = async (e) => {
    e.preventDefault();
    const rows = await q(sb.from('settings').update({
      count_saturdays: f.mode.value === 'ouvrables', saturday_half: f.sathalf.checked, days_per_month: Number(f.dpm.value), tracking_start: f.start.value,
    }).eq('id', 1).select());
    if (rows && rows.length) toast('Paramètres enregistrés.');
  };
}

// ---------------------------------------------------------------- tab: audit journal (admin)
async function tabJournal(el) {
  const [rows, names] = await Promise.all([
    q(sb.from('audit_log').select('*').order('id', { ascending: false }).limit(300)),
    peopleMap(),
  ]);
  if (!rows) return;
  const TABLES = { leave_requests: 'Demande', balance_adjustments: 'Ajustement', profiles: 'Profil', settings: 'Paramètres' };
  const describe = (r) => {
    const o = r.old_data || {}, n = r.new_data || {};
    if (r.table_name === 'leave_requests') {
      const who = names[(n.employee_id || o.employee_id)] || '?';
      if (r.action === 'INSERT') return `${esc(who)} : nouvelle demande ${period(n)} (${num(n.days)} j)`;
      if (o.status !== n.status) return `${esc(who)} ${period(n)} : ${STATUS[o.status]?.[0]} → ${STATUS[n.status]?.[0]}`;
    }
    if (r.table_name === 'balance_adjustments' && r.action === 'INSERT') return `${esc(names[n.employee_id] || '?')} : ${num(n.days)} j — ${esc(n.reason)}`;
    const keys = Object.keys({ ...o, ...n }).filter((k) => !['updated_at', 'created_at'].includes(k) && JSON.stringify(o[k]) !== JSON.stringify(n[k]));
    return esc(keys.map((k) => `${k}: ${o[k] ?? '∅'} → ${n[k] ?? '∅'}`).join(', '));
  };
  el.innerHTML = `<p class="muted">Toutes les modifications, non effaçables (300 dernières).</p>
    <div class="tablewrap"><table><thead><tr><th>Quand</th><th>Qui</th><th>Quoi</th><th>Détail</th></tr></thead>
    <tbody>${rows.map((r) => `<tr><td>${fmtDateTime(r.at)}</td><td>${r.actor ? esc(names[r.actor] || '?') : '<span class="muted">Tableau de bord</span>'}</td>
      <td>${TABLES[r.table_name] || esc(r.table_name)}</td><td class="small">${describe(r)}</td></tr>`).join('')}</tbody></table></div>`;
}

// ---------------------------------------------------------------- boot
sb.auth.onAuthStateChange((event) => {
  if (event === 'SIGNED_OUT') { me = null; isAdmin = false; showLogin(); }
});

(async function boot() {
  if (SUPABASE_URL.includes('VOTRE-PROJET')) {
    app.innerHTML = '<div class="card narrow"><h1>Configuration manquante</h1><p>Remplissez <code>config.js</code> avec l’URL et la clé publique Supabase.</p></div>';
    return;
  }
  const { data: { session } } = await sb.auth.getSession();
  if (linkError) { history.replaceState(null, '', location.pathname); return showLogin(`Lien invalide ou expiré. Demandez un nouveau lien. (${linkError})`); }
  if (!session) return showLogin();
  if (linkType === 'invite' || linkType === 'recovery') {
    history.replaceState(null, '', location.pathname);
    return showSetPassword(linkType === 'invite' ? 'Bienvenue ! Choisissez votre mot de passe' : 'Nouveau mot de passe');
  }
  afterLogin();
})();
