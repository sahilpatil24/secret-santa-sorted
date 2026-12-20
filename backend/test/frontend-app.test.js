// Runs the real frontend/app.js in a simulated browser (jsdom) to check the SRP sign-in flow and screens.
// It cannot check layout, WebGL or real Cognito SRP; see e2e/ for browser tests.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { webcrypto } from 'node:crypto';
import { JSDOM } from 'jsdom';

const APP = readFileSync(new URL('../../frontend/app.js', import.meta.url), 'utf8')
  .replace("import * as CognitoMod from './vendor/cognito-srp.min.js';", 'const CognitoMod = window.__mockCognito;')
  .replace("import('./stage/stage.js')", "Promise.reject(new Error('3D stage is not loaded in tests'))");

const CONFIG = { apiUrl: 'https://api.example/prod', userPoolId: 'ap-south-1_TestPool', region: 'ap-south-1', clientId: 'client123', devAuth: false };
const b64url = (b) => Buffer.from(b).toString('base64url');
const jwt = (claims) => `${b64url('{"alg":"none"}')}.${b64url(JSON.stringify(claims))}.sig`;
const reply = (status, body) => ({ ok: status < 400, status, json: async () => body });
const settle = async () => { for (let i = 0; i < 15; i++) await new Promise((r) => setTimeout(r, 0)); };

async function boot({ url = 'https://santa.example/', config = CONFIG, session, api = () => reply(200, []), srp = {} } = {}) {
  const dom = new JSDOM('<!doctype html><body><canvas id="stage"></canvas><nav id="nav"></nav><main id="main"></main><div id="status"></div></body>', { url, runScripts: 'outside-only', pretendToBeVisual: true });
  const w = dom.window;
  const calls = [];
  const srpCalls = [];
  Object.defineProperty(w, 'crypto', { value: webcrypto });
  w.TextEncoder = TextEncoder;
  w.matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {} });
  w.scrollTo = () => {};
  w.CONFIG = config;
  w.__mockCognito = {
    CognitoUserPool: class {
      constructor(cfg) { this.cfg = cfg; }
      signUp(email, password, attrs, _, cb) {
        srpCalls.push({ op: 'signUp', email, attrs });
        if (srp.signUpErr) cb(new Error(srp.signUpErr)); else cb(null, {});
      }
    },
    CognitoUser: class {
      constructor({ Username, Pool }) { this.username = Username; this.pool = Pool; }
      authenticateUser(details, cb) {
        srpCalls.push({ op: 'authenticateUser', username: details.username });
        if (srp.signInErr) cb.onFailure(new Error(srp.signInErr));
        else cb.onSuccess({ getIdToken: () => ({ getJwtToken: () => jwt({ exp: 4102444800, name: 'Asha', email: details.username }) }) });
      }
      confirmRegistration(code, _, cb) { srpCalls.push({ op: 'confirm', code }); cb(null, 'SUCCESS'); }
      resendConfirmationCode(cb) { srpCalls.push({ op: 'resend' }); cb(null, {}); }
      signOut() { srpCalls.push({ op: 'signOut', username: this.username }); }
    },
    AuthenticationDetails: class { constructor({ Username, Password }) { this.username = Username; this.password = Password; } },
    CognitoUserAttribute: class { constructor(a) { Object.assign(this, a); } },
  };
  w.fetch = async (u, init = {}) => { calls.push({ url: String(u), init }); return api(String(u), init); };
  if (session) w.sessionStorage.setItem('santa.session', JSON.stringify(session));
  w.eval(APP);
  await settle();
  const $ = (sel) => w.document.querySelector(sel);
  const text = () => w.document.body.textContent;
  const click = (label) => { const b = [...w.document.querySelectorAll('button')].find((x) => x.textContent.trim() === label); assert.ok(b, `button "${label}" not found`); b.click(); return settle(); };
  const submit = (form) => { form.dispatchEvent(new w.Event('submit', { cancelable: true, bubbles: true })); return settle(); };
  return { w, calls, srpCalls, $, text, click, submit, session: () => JSON.parse(w.sessionStorage.getItem('santa.session')) };
}
const fresh = () => ({ idToken: jwt({ exp: 4102444800 }), exp: 4102444800_000, name: 'Asha', email: 'asha@example.com' });

test('signed out: renders tabbed Sign in and Create account UI', async () => {
  const t = await boot();
  assert.ok(t.$('input[type=email]'));
  assert.ok(t.$('input[type=password]'));
  await t.click('Create account');
  assert.ok(t.$('input[name=name]'));
});

test('Sign in uses Cognito SRP and stores ID token in sessionStorage only', async () => {
  const t = await boot();
  const form = t.$('form');
  form.elements.email.value = 'asha@example.com';
  form.elements.password.value = 'SecretPass1';
  await t.submit(form);
  assert.equal(t.srpCalls[0].op, 'authenticateUser');
  assert.equal(t.session().name, 'Asha');
  assert.equal(t.w.localStorage.getItem('santa.session'), null);
  assert.ok(t.calls.some((c) => c.url === 'https://api.example/prod/groups'));
});

test('Sign up transitions to verification code step and confirms into signed-in home', async () => {
  const t = await boot();
  await t.click('Create account');
  const form = t.$('form');
  form.elements.name.value = 'Asha';
  form.elements.email.value = 'asha@example.com';
  form.elements.password.value = 'SecretPass1';
  await t.submit(form);
  assert.equal(t.srpCalls[0].op, 'signUp');
  assert.ok(t.$('input[name=code]'));
  t.$('input[name=code]').value = '123456';
  await t.submit(t.$('form'));
  assert.equal(t.srpCalls[1].op, 'confirm');
  assert.equal(t.srpCalls[2].op, 'authenticateUser');
  assert.equal(t.session().name, 'Asha');
});

test('a token about to expire clears session and returns to sign-in instead of calling the API', async () => {
  const t = await boot({ session: { ...fresh(), exp: Date.now() + 5_000 } });
  assert.equal(t.calls.filter((c) => c.url.startsWith('https://api.example')).length, 0);
  assert.equal(t.session(), null);
  assert.ok(t.$('input[type=password]'));
});

test('a 401 from the API clears session and returns to sign-in', async () => {
  const t = await boot({ session: fresh(), api: () => reply(401, { message: 'x' }) });
  assert.equal(t.session(), null);
  assert.ok(t.$('input[type=password]'));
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
  assert.equal(t.session(), null);
  assert.ok(t.srpCalls.some((c) => c.op === 'signOut'));
});

test('Sign out clears the session and calls Cognito signOut', async () => {
  const t = await boot({ session: fresh() });
  await t.click('Sign out');
  assert.equal(t.session(), null);
  assert.ok(t.srpCalls.some((c) => c.op === 'signOut'));
});

test('local test mode signs in with just a name and talks to the API with the dev header', async () => {
  const t = await boot({ config: { apiUrl: '/api', devAuth: true } });
  const form = t.$('form');
  form.elements.name.value = 'Ravi K';
  await t.submit(form);
  const call = t.calls.find((c) => c.url === '/api/groups');
  assert.equal(call.init.headers.authorization, 'Dev ravi-k:Ravi%20K');
});

test('an unconfigured site says so instead of failing silently', async () => {
  const t = await boot({ config: { apiUrl: '', userPoolId: '', clientId: '', devAuth: false } });
  assert.match(t.text(), /Sign-in is not configured/);
});
