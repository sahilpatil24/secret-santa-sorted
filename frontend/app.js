// Secret Santa, Sorted - frontend. No build step, no dependencies.
// All user-supplied text is inserted with textContent (never innerHTML), so names and wishlists cannot inject markup.
const cfg = window.CONFIG ?? {};
const SESSION_KEY = 'santa.session';

/* ---------- tiny DOM helper ---------- */
const h = (tag, attrs = {}, ...kids) => {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v == null || v === false) continue;
    if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else if (k === 'class') el.className = v;
    else if (k === 'style') el.style.cssText = v; // CSSOM, so a strict Content-Security-Policy does not block it
    else el.setAttribute(k, v === true ? '' : v);
  }
  for (const kid of kids.flat()) {
    if (kid == null || kid === false) continue;
    el.append(kid.nodeType ? kid : document.createTextNode(String(kid)));
  }
  return el;
};
const main = document.getElementById('main');
// null and false children are skipped so they never show up as the text "null".
const mount = (...nodes) => { main.replaceChildren(...nodes.flat().filter((n) => n != null && n !== false)); main.focus({ preventScroll: true }); window.scrollTo(0, 0); };

/* ---------- 3D stage (optional: if WebGL or the module fails, the app still works) ---------- */
const soundOn = () => localStorage.getItem('santa.sound') !== '0';
let stage = null;
const want = { scene: 'home', members: null, onGiftClick: null };
const withStage = (fn) => { if (!stage) return; try { fn(stage); } catch (e) { console.warn('stage:', e); } };
const setScene = (name) => { want.scene = name; withStage((s) => s.setScene(name)); };
const setMembers = (g) => {
  want.members = { list: g.members.map((m) => ({ id: m.id, displayName: m.displayName, hasWishlist: m.hasWishlist })), opts: { meId: g.me.id, status: g.status } };
  withStage((s) => s.setMembers(want.members.list, want.members.opts));
};
import('./stage/stage.js').then(({ createStage }) => {
  stage = createStage(document.getElementById('stage'));
  if (!stage) { document.documentElement.classList.add('no-webgl'); return; }
  stage.setSound(soundOn()); stage.setScene(want.scene); stage.onGiftClick(() => want.onGiftClick?.());
  if (want.members) stage.setMembers(want.members.list, want.members.opts);
  window.__stage = stage;
}).catch((e) => { console.warn('3D scene unavailable:', e); document.documentElement.classList.add('no-webgl'); });

/* cleanup that runs when the screen changes (stops live polling and so on) */
let teardown = null;
const setTeardown = (fn) => { try { teardown?.(); } catch { /* ignore */ } teardown = fn; };

/* a little 3D tilt and glare for cards on devices with a mouse */
function tilt(el, max = 4) {
  if (matchMedia('(pointer: coarse)').matches || matchMedia('(prefers-reduced-motion: reduce)').matches) return el;
  el.classList.add('tilt');
  el.addEventListener('pointermove', (e) => {
    const r = el.getBoundingClientRect(); const x = (e.clientX - r.left) / r.width; const y = (e.clientY - r.top) / r.height;
    el.style.setProperty('--ry', `${(x - 0.5) * max * 2}deg`); el.style.setProperty('--rx', `${-(y - 0.5) * max * 2}deg`);
    el.style.setProperty('--mx', `${x * 100}%`); el.style.setProperty('--my', `${y * 100}%`); el.style.setProperty('--glare', '1');
  });
  el.addEventListener('pointerleave', () => { el.style.setProperty('--rx', '0deg'); el.style.setProperty('--ry', '0deg'); el.style.setProperty('--glare', '0'); });
  return el;
}
const fill = (el, ...nodes) => el.replaceChildren(...nodes.flat().filter((n) => n != null && n !== false));
const hue = (str) => { let x = 0; for (const c of String(str)) x = (x * 31 + c.charCodeAt(0)) % 360; return x; };
const avatar = (name) => h('span', { class: 'avatar', style: `--h:${hue(name)}`, 'aria-hidden': 'true' }, (String(name).trim()[0] ?? '?').toUpperCase());

let flashTimer;
function flash(message, kind = 'info') {
  const box = document.getElementById('status');
  box.replaceChildren(h('div', { class: `msg ${kind}` }, message));
  clearTimeout(flashTimer);
  flashTimer = setTimeout(() => box.replaceChildren(), 6000);
}
async function attempt(fn) {
  try { return await fn(); } catch (e) { flash(e.message || 'Something went wrong.', 'error'); return undefined; }
}
function confirmButton(label, confirmLabel, action, cls = '') {
  const b = h('button', { type: 'button', class: cls }, label);
  let timer;
  b.addEventListener('click', () => {
    if (!b.dataset.armed) {
      b.dataset.armed = '1'; b.textContent = confirmLabel; b.classList.add('primary');
      timer = setTimeout(() => { delete b.dataset.armed; b.textContent = label; b.classList.remove('primary'); }, 5000);
      return;
    }
    clearTimeout(timer);
    action();
  });
  return b;
}

/* ---------- session and sign-in ---------- */
// Sign-in happens on Cognito's hosted pages (authorization code flow with PKCE), so passwords never touch this app.
// The ID token lives in sessionStorage (this tab only). No refresh token is kept: when the token is about to expire
// we send the browser through the hosted sign-in again, which is instant while the Cognito session is still valid.
const PKCE_KEY = 'santa.pkce';
const loadSession = () => { try { return JSON.parse(sessionStorage.getItem(SESSION_KEY)); } catch { return null; } };
const saveSession = (s) => sessionStorage.setItem(SESSION_KEY, JSON.stringify(s));
const clearSession = () => sessionStorage.removeItem(SESSION_KEY);

function jwtClaims(token) {
  const part = token.split('.')[1].replace(/-/g, '+').replace(/_/g, '/');
  return JSON.parse(decodeURIComponent(escape(atob(part))));
}

const b64url = (bytes) => btoa(String.fromCharCode(...new Uint8Array(bytes))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const randomString = (n) => b64url(crypto.getRandomValues(new Uint8Array(n)));
const redirectUri = () => `${location.origin}${location.pathname}`;
const authConfigured = () => Boolean(cfg.authDomain && cfg.clientId);
// Navigation goes through one function so tests can observe it (window.santaNavigate is only ever set by tests).
const go = (url) => (typeof window.santaNavigate === 'function' ? window.santaNavigate(url) : location.assign(url));

async function startLogin({ signup = false } = {}) {
  if (!authConfigured()) throw new Error('Sign-in is not configured for this site yet.');
  const verifier = randomString(48);
  const challenge = b64url(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier)));
  const state = randomString(16);
  sessionStorage.setItem(PKCE_KEY, JSON.stringify({ verifier, state, returnTo: location.hash || '#/' }));
  const q = new URLSearchParams({ response_type: 'code', client_id: cfg.clientId, redirect_uri: redirectUri(), scope: 'openid email profile', state, code_challenge: challenge, code_challenge_method: 'S256' });
  go(`${cfg.authDomain}/${signup ? 'signup' : 'oauth2/authorize'}?${q}`);
}

/** Runs once at page load. If the URL carries a sign-in result, finish it. Returns true when it did. */
async function finishLogin() {
  const params = new URLSearchParams(location.search);
  if (!params.has('code') && !params.has('error')) return false;
  const saved = (() => { try { return JSON.parse(sessionStorage.getItem(PKCE_KEY)); } catch { return null; } })();
  sessionStorage.removeItem(PKCE_KEY);
  const back = /^#\/[\w/-]*$/.test(saved?.returnTo ?? '') ? saved.returnTo : '#/';
  history.replaceState(null, '', `${location.pathname}${back}`); // remove the code from the address bar and history
  if (params.has('error')) { flash(`Sign-in did not finish: ${params.get('error_description') ?? params.get('error')}`, 'error'); return true; }
  if (!saved || saved.state !== params.get('state')) { flash('Sign-in could not be verified. Please try again.', 'error'); return true; }
  try {
    const res = await fetch(`${cfg.authDomain}/oauth2/token`, {
      method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ grant_type: 'authorization_code', client_id: cfg.clientId, code: params.get('code'), redirect_uri: redirectUri(), code_verifier: saved.verifier }),
    });
    const data = await res.json();
    if (!res.ok || !data.id_token) throw new Error(data.error ?? 'token exchange failed');
    const c = jwtClaims(data.id_token);
    saveSession({ idToken: data.id_token, exp: c.exp * 1000, name: c.name || String(c.email).split('@')[0], email: c.email });
  } catch (e) { flash('Sign-in failed. Please try again.', 'error'); console.warn('sign-in:', e); }
  return true;
}

async function authHeader() {
  const s = loadSession();
  if (!s) throw new Error('Please sign in.');
  if (s.dev) return `Dev ${s.id}:${encodeURIComponent(s.name)}`;
  if (s.exp - Date.now() < 30_000) { await reauth(); throw new Error('Your session ended. Signing you in again...'); }
  return s.idToken;
}

/** Token expired or rejected: go through the hosted sign-in again (instant if the Cognito session is still valid). */
async function reauth() {
  const s = loadSession();
  clearSession(); renderNav();
  if (s?.dev || !authConfigured()) return route();
  await startLogin();
}

function signOut() {
  const s = loadSession();
  clearSession(); renderNav();
  if (s?.dev || !authConfigured()) return route();
  go(`${cfg.authDomain}/logout?${new URLSearchParams({ client_id: cfg.clientId, logout_uri: redirectUri() })}`);
}

/* ---------- API ---------- */
async function api(method, path, body) {
  const res = await fetch(`${cfg.apiUrl}${path}`, {
    method,
    headers: { authorization: await authHeader(), ...(body ? { 'content-type': 'application/json' } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  const data = await res.json().catch(() => ({}));
  if (res.status === 401) { await reauth(); throw new Error('Your session ended. Signing you in again...'); }
  if (!res.ok) throw new Error(data.message ?? `Request failed (${res.status}).`);
  return data;
}

/* ---------- formatting ---------- */
const money = (amount, currency) => { try { return new Intl.NumberFormat(undefined, { style: 'currency', currency, maximumFractionDigits: 0 }).format(amount); } catch { return `${amount} ${currency}`; } };
const longDate = (d) => new Date(`${d}T00:00:00`).toLocaleDateString(undefined, { day: 'numeric', month: 'long', year: 'numeric' });

/* ---------- screens ---------- */
function renderNav() {
  const nav = document.getElementById('nav');
  const s = loadSession();
  const sound = h('button', { type: 'button', class: 'icon-btn', title: 'Chime sounds on or off', 'aria-label': 'Chime sounds', 'aria-pressed': String(soundOn()),
    onclick: () => { const on = !soundOn(); localStorage.setItem('santa.sound', on ? '1' : '0'); sound.setAttribute('aria-pressed', String(on)); sound.textContent = on ? '🔔' : '🔕'; withStage((st) => st.setSound(on)); } }, soundOn() ? '🔔' : '🔕');
  nav.replaceChildren(sound, ...(s ? [h('span', { class: 'who' }, s.name), h('button', { type: 'button', onclick: signOut }, 'Sign out')] : []));
}

function authScreen() {
  const field = (label, name) => [h('label', { for: name }, label), h('input', { id: name, name, type: 'text', required: true, maxlength: 40 })];
  let panelBody;
  if (cfg.devAuth) {
    panelBody = h('form', { onsubmit: (e) => { e.preventDefault(); const name = e.target.elements.name.value.trim(); saveSession({ dev: true, id: name.toLowerCase().replace(/[^a-z0-9]+/g, '-').slice(0, 40) || 'guest', name }); renderNav(); route(); } },
      h('p', { class: 'banner' }, 'Local test mode. Type any name to sign in as that person. Open a private window to be a second person.'),
      field('Your name', 'name'), h('div', { class: 'row' }, h('button', { class: 'primary' }, 'Continue')));
  } else if (!authConfigured()) {
    panelBody = h('p', { class: 'banner warn' }, 'Sign-in is not configured for this site yet. The site owner needs to set COGNITO_DOMAIN and USER_POOL_CLIENT_ID.');
  } else {
    panelBody = h('div', {},
      h('p', { class: 'muted' }, 'You sign in on a secure page run by Amazon Cognito. We never see your password. You can add an authenticator app for extra protection there.'),
      h('div', { class: 'row' },
        h('button', { type: 'button', class: 'primary big', onclick: () => attempt(() => startLogin()) }, 'Sign in'),
        h('button', { type: 'button', class: 'big', onclick: () => attempt(() => startLogin({ signup: true })) }, 'Create account')));
  }
  setScene('home');
  mount(h('div', { class: 'hero' }, h('p', { class: 'eyebrow' }, 'Private gift exchanges'), h('h1', {}, 'Who did you draw? Only you will know.')),
    h('p', { class: 'lede' }, 'Run a gift exchange for friends in different cities. Set a budget, share a wishlist privately, and let the app handle the draw, including the people who cannot draw each other.'),
    h('div', { class: 'chips' }, h('span', { class: 'chip' }, h('b', {}, '🔒'), ' Nobody sees who drew whom'), h('span', { class: 'chip' }, h('b', {}, '🧠'), ' Smart rules'), h('span', { class: 'chip' }, h('b', {}, '⚡'), ' Live updates')),
    tilt(h('div', { class: 'panel' }, panelBody), 3),
    h('p', { class: 'hint-3d' }, '✨ The tree is alive. Click the star, the baubles and the gifts.'));
}

async function homeScreen() {
  setScene('home');
  const groups = await api('GET', '/groups');
  mount(
    h('div', { class: 'hero' }, h('p', { class: 'eyebrow' }, 'Welcome back'), h('h1', {}, 'Your exchanges')),
    groups.length
      ? h('div', {}, groups.map((g) => tilt(h('div', { class: 'panel' }, h('a', { class: 'group-link', href: `#/g/${g.groupId}` }, h('span', { class: 'who' }, avatar(g.name), h('span', {}, g.name)), h('span', { class: 'arrow', 'aria-hidden': 'true' }, '→'))), 3)))
      : h('p', { class: 'lede' }, 'You are not in any exchange yet. Start one, or join with a code a friend sent you.'),
    h('div', { class: 'row' }, h('a', { class: 'button primary big', href: '#/new' }, 'Start an exchange'), h('a', { class: 'button big', href: '#/join' }, 'Join with a code')),
    h('div', { class: 'panel' }, h('h3', {}, 'Your account'),
      h('p', { class: 'muted' }, 'Deleting your account removes you from every exchange (the draw is patched for the others), deletes exchanges you organize for everyone, and deletes your sign-in.'),
      confirmButton('Delete my account', 'Yes, delete everything', () => attempt(async () => { await api('DELETE', '/me'); flash('Your account was deleted.'); signOut(); }), 'quiet')),
  );
}

function newGroupScreen() {
  setScene('home');
  const s = loadSession();
  mount(h('h1', {}, 'Start an exchange'), h('form', { class: 'panel', onsubmit: (e) => attempt(async () => {
    e.preventDefault();
    const f = e.target.elements;
    const out = await api('POST', '/groups', { name: f.name.value, budget: Number(f.budget.value), currency: f.currency.value, exchangeDate: f.date.value || undefined, displayName: f.me.value });
    location.hash = `#/g/${out.groupId}`;
  }) },
    h('label', { for: 'name' }, 'Name of the exchange'), h('input', { id: 'name', name: 'name', required: true, maxlength: 60, placeholder: 'Christmas 2026 with the old hostel gang' }),
    h('div', { class: 'grid2' },
      h('div', {}, h('label', { for: 'budget' }, 'Budget per gift'), h('input', { id: 'budget', name: 'budget', type: 'number', min: 1, required: true, value: 1000 })),
      h('div', {}, h('label', { for: 'currency' }, 'Currency'), h('select', { id: 'currency', name: 'currency' }, ['INR', 'USD', 'EUR', 'GBP', 'AED', 'AUD', 'CAD', 'SGD'].map((c) => h('option', { value: c }, c))))),
    h('label', { for: 'date' }, 'Exchange date (optional)'), h('input', { id: 'date', name: 'date', type: 'date' }),
    h('label', { for: 'me' }, 'Your name in this group'), h('input', { id: 'me', name: 'me', required: true, maxlength: 40, value: s?.name ?? '' }),
    h('div', { class: 'row' }, h('button', { class: 'primary' }, 'Create exchange'))));
}

function joinScreen(code = '') {
  setScene('home');
  const s = loadSession();
  mount(h('h1', {}, 'Join an exchange'), h('form', { class: 'panel', onsubmit: (e) => attempt(async () => {
    e.preventDefault();
    const out = await api('POST', '/groups/join', { joinCode: e.target.elements.code.value, displayName: e.target.elements.me.value });
    location.hash = `#/g/${out.groupId}`;
  }) },
    h('label', { for: 'code' }, 'Join code'), h('input', { id: 'code', name: 'code', required: true, maxlength: 12, value: code, autocapitalize: 'characters' }),
    h('label', { for: 'me' }, 'Your name in this group'), h('input', { id: 'me', name: 'me', required: true, maxlength: 40, value: s?.name ?? '' }),
    h('div', { class: 'row' }, h('button', { class: 'primary' }, 'Join'))));
}

const lastStatus = {};

async function groupScreen(id) {
  setScene('group');
  const reload = () => groupScreen(id);
  let g = await api('GET', `/groups/${id}`);
  const wasStatus = lastStatus[id]; lastStatus[id] = g.status;
  const open = g.status === 'open';
  const drawn = g.status === 'drawn' || g.status === 'repairing';
  const shareLink = `${location.origin}${location.pathname}#/join/${g.joinCode}`;
  const liveEl = h('span', { class: 'live', title: 'This page updates by itself' }, 'Live');

  const statsBox = h('div', { class: 'stats' });
  const renderStats = (cur) => {
    const wl = cur.members.filter((m) => m.hasWishlist).length;
    const days = cur.exchangeDate ? Math.ceil((new Date(`${cur.exchangeDate}T00:00:00`) - Date.now()) / 864e5) : null;
    fill(statsBox, 
      h('span', { class: 'chip' }, h('b', {}, cur.members.length), cur.members.length === 1 ? ' person' : ' people'),
      h('span', { class: 'chip' }, h('b', {}, `${wl}/${cur.members.length}`), ' wishlists in'),
      days != null && days >= 0 ? h('span', { class: 'chip' }, h('b', {}, days === 0 ? 'Today' : days), days === 0 ? '' : days === 1 ? ' day to go' : ' days to go') : null,
      liveEl);
  };

  const wishlistForm = h('form', { class: 'panel', onsubmit: (e) => attempt(async () => {
    e.preventDefault();
    const items = e.target.elements.items.value.split('\n').map((x) => x.trim()).filter(Boolean);
    await api('PUT', `/groups/${id}/wishlist`, { items, note: e.target.elements.note.value });
    flash('Wishlist saved. Only the person who draws you will see it.');
    withStage((s) => s.pulse());
    const cur = await api('GET', `/groups/${id}`); applyMembers(cur);
  }) },
    h('h3', {}, 'Your wishlist'),
    h('p', { class: 'muted' }, 'One idea per line. Only the person who draws you can see this.'),
    h('label', { for: 'items' }, 'Ideas'), h('textarea', { id: 'items', name: 'items', maxlength: 3000 }, g.me.wishlist.items.join('\n')),
    h('label', { for: 'note' }, 'Anything to avoid (optional)'), h('input', { id: 'note', name: 'note', maxlength: 300, value: g.me.wishlist.note }),
    h('div', { class: 'row' }, h('button', { class: 'primary' }, 'Save wishlist')));

  const peopleBox = h('div', { class: 'panel' });
  const renderPeople = (cur) => {
    const wasDrawn = cur.status === 'drawn' || cur.status === 'repairing';
    peopleBox.replaceChildren(h('h3', {}, `People (${cur.members.length})`), h('ul', { class: 'list' }, cur.members.map((m) => {
      const self = m.id === cur.me.id;
      const label = self ? `${m.displayName} (you)` : m.displayName;
      let action = null;
      if (cur.isOrganizer && !self) action = confirmButton('Remove', 'Confirm remove', () => attempt(async () => { await api('DELETE', `/groups/${id}/members/${m.id}`); flash(wasDrawn ? 'Removed. The draw was patched.' : 'Removed.'); reload(); }), 'quiet');
      if (self && !m.isOrganizer) action = confirmButton('Leave', 'Confirm leave', () => attempt(async () => { await api('DELETE', `/groups/${id}/members/${m.id}`); location.hash = '#/'; }), 'quiet');
      return h('li', {}, h('span', { class: 'who' }, avatar(m.displayName), h('span', {}, label, m.isOrganizer ? ' (organizer)' : '', h('span', { class: 'muted' }, m.hasWishlist ? ' - wishlist added' : ' - no wishlist yet'))), action);
    })));
  };

  const ruleBox = h('div');
  const renderRules = (cur) => {
    const others = cur.members;
    const ruleForm = open && others.length >= 2 ? h('form', { onsubmit: (e) => attempt(async () => {
      e.preventDefault();
      const f = e.target.elements;
      await api('POST', `/groups/${id}/rules`, { a: f.a.value, b: f.b.value, directed: f.directed.checked });
      reload();
    }) },
      h('div', { class: 'grid2' },
        h('div', {}, h('label', { for: 'a' }, 'Person'), h('select', { id: 'a', name: 'a' }, others.map((m) => h('option', { value: m.id }, m.displayName)))),
        h('div', {}, h('label', { for: 'b' }, 'Cannot draw'), h('select', { id: 'b', name: 'b' }, others.map((m, i) => h('option', { value: m.id, selected: i === 1 }, m.displayName))))),
      h('label', { class: 'check' }, h('input', { type: 'checkbox', name: 'directed' }), 'One way only (otherwise neither can draw the other)'),
      h('div', { class: 'row' }, h('button', {}, 'Add rule'))) : null;
    const rules = cur.rules.length
      ? h('ul', { class: 'list' }, cur.rules.map((r) => h('li', {}, h('span', {}, r.directed ? `${r.aName} cannot draw ${r.bName}` : `${r.aName} and ${r.bName} cannot draw each other`),
        open ? h('button', { class: 'quiet', type: 'button', onclick: () => attempt(async () => { await api('DELETE', `/groups/${id}/rules/${r.id}`); reload(); }) }, 'Remove') : null)))
      : h('p', { class: 'muted' }, 'No rules yet. Use rules for couples, housemates or people who drew each other last year.');
    fill(ruleBox, h('h3', {}, 'Rules'), rules, ruleForm);
  };

  function applyMembers(cur) { g = cur; renderStats(cur); renderPeople(cur); if (cur.isOrganizer && !ruleBox.contains(document.activeElement)) renderRules(cur); setMembers(cur); }
  applyMembers(g);

  const parts = [
    h('h1', {}, g.name),
    h('p', { class: 'lede' }, `Budget ${money(g.budget, g.currency)} per gift.`, g.exchangeDate ? ` Gifts are exchanged on ${longDate(g.exchangeDate)}.` : ''),
    statsBox,
    h('p', { class: 'hint-3d' }, '✨ Every glowing bauble is a person. Gold means their wishlist is in.'),
  ];
  if (g.resetReason) parts.push(h('p', { class: 'banner warn' }, `${g.resetReason} The organizer needs to run the draw again.`));
  if (drawn) parts.push(h('div', { class: 'banner' }, h('p', {}, 'The draw is done. Your match is ready.'), h('a', { class: 'button primary', href: `#/g/${id}/draw` }, 'Open my gift')));
  else parts.push(h('p', { class: 'banner' }, 'The draw has not been run yet. Add your wishlist while you wait.'));
  if (open) parts.push(h('div', { class: 'panel' }, h('h3', {}, 'Invite friends'), h('p', { class: 'joincode' }, g.joinCode),
    h('div', { class: 'row' }, h('button', { type: 'button', onclick: () => navigator.clipboard?.writeText(shareLink).then(() => flash('Invite link copied.'), () => flash(shareLink)) }, 'Copy invite link'))));
  parts.push(wishlistForm, peopleBox);

  if (g.isOrganizer) {
    const drawBtn = confirmButton(open ? 'Run the draw' : 'Redraw everyone', open ? 'Confirm: draw now' : 'Confirm: everyone gets a new match', () => attempt(async () => {
      await api('POST', `/groups/${id}/draw`, { force: !open });
      flash('Draw complete. Everyone can open their match now.');
      reload();
    }), open ? 'primary' : '');
    parts.push(h('div', { class: 'panel' }, h('h3', {}, 'Organizer'),
      h('p', { class: 'muted' }, 'You will not be able to see who drew whom. Nobody can, including you.'),
      ruleBox,
      h('div', { class: 'row' }, drawBtn, g.members.length < 3 ? h('span', { class: 'muted' }, 'Needs at least 3 people.') : null),
      h('div', { class: 'row' }, confirmButton('Delete this exchange', 'Yes, delete it for everyone', () => attempt(async () => { await api('DELETE', `/groups/${id}`); flash('Exchange deleted.'); location.hash = '#/'; }), 'quiet')),
      g.expiresAt ? h('p', { class: 'muted' }, `Everything in this exchange is deleted automatically on ${new Date(g.expiresAt).toLocaleDateString(undefined, { day: 'numeric', month: 'long', year: 'numeric' })}.`) : null));
  }
  mount(parts);
  if (wasStatus === 'open' && g.status !== 'open') setTimeout(() => withStage((s) => s.celebrate()), 500);

  // live updates: poll quietly, patch the people, rules and the 3D ring in place, reload only when the draw changes
  const signature = (x) => JSON.stringify(x.members.map((m) => [m.id, m.displayName, m.hasWishlist]));
  let memberSig = signature(g); let statusSig = `${g.status}|${g.resetReason ?? ''}`;
  const typing = () => main.contains(document.activeElement) && /^(INPUT|TEXTAREA|SELECT)$/.test(document.activeElement.tagName);
  let busy = false;
  async function poll() {
    if (document.hidden || busy) return;
    busy = true;
    try {
      const n = await api('GET', `/groups/${id}`);
      liveEl.classList.remove('off');
      const nStatus = `${n.status}|${n.resetReason ?? ''}`;
      if (nStatus !== statusSig) { if (typing()) return; statusSig = nStatus; return void reload(); }
      const nSig = signature(n);
      if (nSig !== memberSig) {
        const before = new Set(g.members.map((m) => m.id));
        const joined = n.members.filter((m) => !before.has(m.id)).map((m) => m.displayName);
        memberSig = nSig; applyMembers(n);
        if (joined.length) flash(`${joined.join(', ')} just joined.`);
      }
    } catch { liveEl.classList.add('off'); } finally { busy = false; }
  }
  const timer = setInterval(poll, 5000);
  const onVis = () => { if (!document.hidden) poll(); };
  document.addEventListener('visibilitychange', onVis);
  setTeardown(() => { clearInterval(timer); document.removeEventListener('visibilitychange', onVis); });
}

async function drawScreen(id) {
  setScene('gift');
  const d = await api('GET', `/groups/${id}/my-draw`);
  const name = d.recipient.displayName;
  const reveal = h('div', { class: 'panel revealed', hidden: true, 'aria-live': 'polite' },
    h('h3', { class: 'recipient' }, `You are buying for ${name}`),
    h('p', {}, `Budget: ${money(d.budget, d.currency)}.`, d.exchangeDate ? ` Exchange on ${longDate(d.exchangeDate)}.` : ''),
    h('h3', {}, 'Their wishlist'),
    d.recipient.wishlist.items.length ? h('ul', {}, d.recipient.wishlist.items.map((i) => h('li', {}, i))) : h('p', { class: 'muted' }, 'They have not added any ideas yet. Check back later.'),
    d.recipient.wishlist.note ? h('p', {}, `Please avoid: ${d.recipient.wishlist.note}`) : null);

  let opened = false;
  const btn = h('button', { type: 'button', class: 'primary big', 'aria-expanded': 'false', onclick: () => toggle() }, 'Open your gift');
  function toggle() {
    opened = !opened;
    reveal.hidden = !opened;
    btn.setAttribute('aria-expanded', String(opened));
    btn.textContent = opened ? 'Hide it again' : 'Open your gift';
    btn.classList.toggle('primary', !opened);
    withStage((s) => (opened ? s.openGift(name) : s.closeGift()));
    if (opened) setTimeout(() => reveal.scrollIntoView({ behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth', block: 'nearest' }), 900);
  }
  want.onGiftClick = () => { if (!opened) toggle(); };
  setTeardown(() => { want.onGiftClick = null; withStage((s) => s.closeGift()); });

  mount(h('p', {}, h('a', { href: `#/g/${id}` }, '← Back to the exchange')), h('h1', {}, 'Your gift is ready'),
    d.notice ? h('p', { class: 'banner warn' }, d.notice) : null,
    h('p', { class: 'lede' }, 'Keep this to yourself until the exchange. Check nobody is looking, then open it.'),
    h('div', { class: 'gift-stage', 'aria-hidden': 'true' }),
    h('div', { class: 'gift-actions' }, btn), reveal);
}

/* ---------- router ---------- */
async function route() {
  setTeardown(null);
  renderNav();
  if (!loadSession()) return authScreen();
  const path = location.hash.replace(/^#/, '') || '/';
  await attempt(async () => {
    let m;
    if (path === '/') return await homeScreen();
    if (path === '/new') return newGroupScreen();
    if ((m = path.match(/^\/join(?:\/([\w-]+))?$/))) return joinScreen(m[1] ?? '');
    if ((m = path.match(/^\/g\/([\w-]+)\/draw$/))) return await drawScreen(m[1]);
    if ((m = path.match(/^\/g\/([\w-]+)$/))) return await groupScreen(m[1]);
    location.hash = '#/';
  });
}
window.addEventListener('hashchange', route);
finishLogin().finally(() => route());
