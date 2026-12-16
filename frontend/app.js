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
    else el.setAttribute(k, v === true ? '' : v);
  }
  for (const kid of kids.flat()) {
    if (kid == null || kid === false) continue;
    el.append(kid.nodeType ? kid : document.createTextNode(String(kid)));
  }
  return el;
};
const main = document.getElementById('main');
const mount = (...nodes) => { main.replaceChildren(...nodes.flat()); main.focus({ preventScroll: true }); window.scrollTo(0, 0); };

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
const loadSession = () => { try { return JSON.parse(localStorage.getItem(SESSION_KEY)); } catch { return null; } };
const saveSession = (s) => localStorage.setItem(SESSION_KEY, JSON.stringify(s));
const clearSession = () => localStorage.removeItem(SESSION_KEY);

function jwtClaims(token) {
  const part = token.split('.')[1].replace(/-/g, '+').replace(/_/g, '/');
  return JSON.parse(decodeURIComponent(escape(atob(part))));
}

async function cognito(target, payload) {
  const res = await fetch(`https://cognito-idp.${cfg.region}.amazonaws.com/`, {
    method: 'POST',
    headers: { 'content-type': 'application/x-amz-json-1.1', 'x-amz-target': `AWSCognitoIdentityProviderService.${target}` },
    body: JSON.stringify(payload),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const friendly = {
      UsernameExistsException: 'An account with this email already exists. Sign in instead.',
      NotAuthorizedException: 'Wrong email or password.',
      CodeMismatchException: 'That code is not right. Check the email and try again.',
      ExpiredCodeException: 'That code has expired. Request a new one.',
      InvalidPasswordException: 'Use at least 8 characters with an upper-case letter, a lower-case letter and a number.',
    }[data.__type?.split('#').pop()];
    const err = new Error(friendly ?? data.message ?? 'Sign-in failed.');
    err.type = data.__type?.split('#').pop();
    throw err;
  }
  return data;
}

function sessionFromAuth(result, fallbackRefresh) {
  const idToken = result.IdToken;
  const c = jwtClaims(idToken);
  return { idToken, refreshToken: result.RefreshToken ?? fallbackRefresh, exp: c.exp * 1000, name: c.name || String(c.email).split('@')[0], email: c.email };
}

async function authHeader() {
  let s = loadSession();
  if (!s) throw new Error('Please sign in.');
  if (s.dev) return `Dev ${s.id}:${encodeURIComponent(s.name)}`;
  if (s.exp - Date.now() < 60_000) {
    try {
      const out = await cognito('InitiateAuth', { AuthFlow: 'REFRESH_TOKEN_AUTH', ClientId: cfg.clientId, AuthParameters: { REFRESH_TOKEN: s.refreshToken } });
      s = sessionFromAuth(out.AuthenticationResult, s.refreshToken);
      saveSession(s);
    } catch { signOut(); throw new Error('Your session expired. Please sign in again.'); }
  }
  return s.idToken;
}

function signOut() { clearSession(); renderNav(); route(); }

/* ---------- API ---------- */
async function api(method, path, body) {
  const res = await fetch(`${cfg.apiUrl}${path}`, {
    method,
    headers: { authorization: await authHeader(), ...(body ? { 'content-type': 'application/json' } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  const data = await res.json().catch(() => ({}));
  if (res.status === 401) { signOut(); throw new Error('Please sign in again.'); }
  if (!res.ok) throw new Error(data.message ?? `Request failed (${res.status}).`);
  return data;
}

/* ---------- formatting ---------- */
const money = (amount, currency) => { try { return new Intl.NumberFormat(undefined, { style: 'currency', currency, maximumFractionDigits: 0 }).format(amount); } catch { return `${amount} ${currency}`; } };
const longDate = (d) => new Date(`${d}T00:00:00`).toLocaleDateString(undefined, { day: 'numeric', month: 'long', year: 'numeric' });

