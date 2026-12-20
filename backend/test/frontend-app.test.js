// Runs the real frontend/app.js in a simulated browser (jsdom) to check the sign-in flow and a few screens.
// It cannot check layout, WebGL or real Cognito pages; see e2e/ for browser tests.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createHash, webcrypto } from 'node:crypto';
import { JSDOM } from 'jsdom';

const APP = readFileSync(new URL('../../frontend/app.js', import.meta.url), 'utf8')
  .replace("import('./stage/stage.js')", "Promise.reject(new Error('3D stage is not loaded in tests'))");
const AUTH = 'https://santa-test.auth.ap-south-1.amazoncognito.com';
const CONFIG = { apiUrl: 'https://api.example/prod', authDomain: AUTH, clientId: 'client123', devAuth: false };
const b64url = (b) => Buffer.from(b).toString('base64url');
const jwt = (claims) => `${b64url('{"alg":"none"}')}.${b64url(JSON.stringify(claims))}.sig`;
const reply = (status, body) => ({ ok: status < 400, status, json: async () => body });
const settle = async () => { for (let i = 0; i < 15; i++) await new Promise((r) => setTimeout(r, 0)); };

async function boot({ url = 'https://santa.example/', config = CONFIG, session, pkce, api = () => reply(200, []), token } = {}) {
  const dom = new JSDOM('<!doctype html><body><canvas id="stage"></canvas><nav id="nav"></nav><main id="main"></main><div id="status"></div></body>', { url, runScripts: 'outside-only', pretendToBeVisual: true });
  const w = dom.window;
  const nav = []; const calls = [];
  Object.defineProperty(w, 'crypto', { value: webcrypto });
  w.TextEncoder = TextEncoder;
  w.matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {} });
  w.scrollTo = () => {};
  w.santaNavigate = (u) => nav.push(u);
  w.CONFIG = config;
  w.fetch = async (u, init = {}) => {
    calls.push({ url: String(u), init });
    if (String(u) === `${AUTH}/oauth2/token`) return token ? token(init) : reply(200, { id_token: jwt({ exp: 4102444800, name: 'Asha', email: 'asha@example.com' }) });
    return api(String(u), init);
  };
  if (session) w.sessionStorage.setItem('santa.session', JSON.stringify(session));
  if (pkce) w.sessionStorage.setItem('santa.pkce', JSON.stringify(pkce));
  w.eval(APP);
  await settle();
  const $ = (sel) => w.document.querySelector(sel);
  const text = () => w.document.body.textContent;
  const click = (label) => { const b = [...w.document.querySelectorAll('button')].find((x) => x.textContent.trim() === label); assert.ok(b, `button "${label}" not found`); b.click(); return settle(); };
  return { w, nav, calls, $, text, click, session: () => JSON.parse(w.sessionStorage.getItem('santa.session')) };
}
const fresh = () => ({ idToken: jwt({ exp: 4102444800 }), exp: 4102444800_000, name: 'Asha', email: 'asha@example.com' });

test('signed out: offers hosted sign-in and sign-up, and no password field exists in our page', async () => {
  const t = await boot();
  assert.ok([...t.w.document.querySelectorAll('button')].some((b) => b.textContent.trim() === 'Sign in'));
  assert.ok([...t.w.document.querySelectorAll('button')].some((b) => b.textContent.trim() === 'Create account'));
  assert.equal(t.w.document.querySelectorAll('input[type=password]').length, 0);
  assert.deepEqual(t.nav, []);
});

test('Sign in starts an authorization-code flow with a valid PKCE challenge', async () => {
  const t = await boot();
  await t.click('Sign in');
  const u = new URL(t.nav[0]);
  assert.equal(`${u.origin}${u.pathname}`, `${AUTH}/oauth2/authorize`);
  const p = u.searchParams;
  assert.equal(p.get('response_type'), 'code');
  assert.equal(p.get('client_id'), 'client123');
  assert.equal(p.get('redirect_uri'), 'https://santa.example/');
  assert.equal(p.get('code_challenge_method'), 'S256');
  const saved = JSON.parse(t.w.sessionStorage.getItem('santa.pkce'));
  assert.equal(p.get('state'), saved.state);
  assert.equal(p.get('code_challenge'), createHash('sha256').update(saved.verifier).digest('base64url'));
  assert.ok(saved.verifier.length >= 43);
  await t.click('Create account');
  assert.equal(new URL(t.nav[1]).pathname, '/signup');
});

test('callback: exchanges the code with the verifier, keeps the ID token in sessionStorage only, cleans the URL', async () => {
  const t = await boot({
    url: 'https://santa.example/?code=abc123&state=S1#/g/xyz',
    pkce: { verifier: 'V'.repeat(64), state: 'S1', returnTo: '#/g/xyz' },
    api: () => reply(404, { message: 'Group not found.' }),
  });
  const tokenCall = t.calls.find((c) => c.url === `${AUTH}/oauth2/token`);
  const body = new URLSearchParams(tokenCall.init.body);
  assert.equal(body.get('grant_type'), 'authorization_code');
  assert.equal(body.get('code'), 'abc123');
  assert.equal(body.get('code_verifier'), 'V'.repeat(64));
  assert.equal(body.get('redirect_uri'), 'https://santa.example/');
  assert.equal(t.w.location.search, '');
  assert.equal(t.w.location.hash, '#/g/xyz');
  assert.equal(t.session().name, 'Asha');
  assert.equal(t.session().refreshToken, undefined);
  assert.equal(t.w.localStorage.getItem('santa.session'), null);
  assert.equal(t.w.sessionStorage.getItem('santa.pkce'), null);
  const apiCall = t.calls.find((c) => c.url === 'https://api.example/prod/groups/xyz');
  assert.match(apiCall.init.headers.authorization, /^eyJ|^[A-Za-z0-9_-]+\./);
});

test('callback with a state that does not match is rejected', async () => {
  const t = await boot({ url: 'https://santa.example/?code=abc&state=WRONG', pkce: { verifier: 'v', state: 'S1', returnTo: '#/' } });
  assert.equal(t.calls.filter((c) => c.url.endsWith('/oauth2/token')).length, 0);
  assert.equal(t.session(), null);
  assert.match(t.$('#status').textContent, /could not be verified/);
});

test('callback with an error from the sign-in page shows it and signs nobody in', async () => {
  const t = await boot({ url: 'https://santa.example/?error=access_denied&error_description=Nope', pkce: { verifier: 'v', state: 's', returnTo: '#/' } });
  assert.match(t.$('#status').textContent, /Nope/);
  assert.equal(t.session(), null);
});

test('a failed token exchange does not sign the user in', async () => {
  const t = await boot({ url: 'https://santa.example/?code=c&state=S1', pkce: { verifier: 'v', state: 'S1', returnTo: '#/' }, token: () => reply(400, { error: 'invalid_grant' }) });
  assert.equal(t.session(), null);
  assert.match(t.$('#status').textContent, /Sign-in failed/);
});

test('a token about to expire sends the browser back through sign-in instead of calling the API', async () => {
  const t = await boot({ session: { ...fresh(), exp: Date.now() + 5_000 } });
  assert.equal(t.calls.filter((c) => c.url.startsWith('https://api.example')).length, 0);
  assert.equal(new URL(t.nav[0]).pathname, '/oauth2/authorize');
  assert.equal(t.session(), null);
});

test('a 401 from the API starts a new sign-in', async () => {
  const t = await boot({ session: fresh(), api: () => reply(401, { message: 'x' }) });
  assert.equal(new URL(t.nav[0]).pathname, '/oauth2/authorize');
});

test('home: names are rendered as text, and deleting the account takes two clicks and then signs out', async () => {
  const t = await boot({ session: fresh(), api: (u, init) => (init.method === 'DELETE' ? reply(200, { deleted: true }) : reply(200, [{ groupId: 'g1', name: '<img src=x onerror=alert(1)>' }])) });
  assert.equal(t.w.document.querySelectorAll('main img').length, 0);
  assert.match(t.text(), /<img src=x onerror=alert\(1\)>/);
  await t.click('Delete my account');
  assert.equal(t.calls.filter((c) => c.init.method === 'DELETE').length, 0);
  await t.click('Yes, delete everything');
  const del = t.calls.find((c) => c.init.method === 'DELETE');
  assert.equal(del.url, 'https://api.example/prod/me');
  const out = new URL(t.nav.at(-1));
  assert.equal(out.pathname, '/logout');
  assert.equal(out.searchParams.get('logout_uri'), 'https://santa.example/');
  assert.equal(t.session(), null);
});

test('Sign out clears the session and goes to the hosted logout', async () => {
  const t = await boot({ session: fresh() });
  await t.click('Sign out');
  assert.equal(t.session(), null);
  assert.equal(new URL(t.nav.at(-1)).searchParams.get('client_id'), 'client123');
});

test('local test mode signs in with just a name and talks to the API with the dev header', async () => {
  const t = await boot({ config: { apiUrl: '/api', devAuth: true } });
  const form = t.$('form');
  form.elements.name.value = 'Ravi K';
  form.dispatchEvent(new t.w.Event('submit', { cancelable: true, bubbles: true }));
  await settle();
  const call = t.calls.find((c) => c.url === '/api/groups');
  assert.equal(call.init.headers.authorization, 'Dev ravi-k:Ravi%20K');
  assert.equal(t.nav.length, 0);
});

test('an unconfigured site says so instead of failing silently', async () => {
  const t = await boot({ config: { apiUrl: '', authDomain: '', clientId: '', devAuth: false } });
  assert.match(t.text(), /Sign-in is not configured/);
});
