// Tests for frontend/build-lib.js (what Amplify runs at build time) and a lint for patterns a strict CSP would block.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildConfig, buildCsp, importMapHash, injectCsp, missingVendorFiles } from '../../frontend/build-lib.js';

const FRONTEND = join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'frontend');
const html = readFileSync(join(FRONTEND, 'index.html'), 'utf8').replace(/\s*<meta http-equiv="Content-Security-Policy"[^>]*>/g, '');
const env = { API_URL: 'https://abc.execute-api.ap-south-1.amazonaws.com/', COGNITO_DOMAIN: 'https://santa-x.auth.ap-south-1.amazoncognito.com/', USER_POOL_CLIENT_ID: 'cl123' };

test('buildConfig trims trailing slashes and requires every variable', () => {
  assert.deepEqual(buildConfig(env), { apiUrl: 'https://abc.execute-api.ap-south-1.amazonaws.com', authDomain: 'https://santa-x.auth.ap-south-1.amazoncognito.com', clientId: 'cl123', devAuth: false });
  for (const k of Object.keys(env)) assert.throws(() => buildConfig({ ...env, [k]: '' }), new RegExp(k));
});

test('buildConfig refuses non-https and malformed URLs', () => {
  assert.throws(() => buildConfig({ ...env, API_URL: 'http://api.example' }), /https/);
  assert.throws(() => buildConfig({ ...env, COGNITO_DOMAIN: 'not a url' }), /valid URL/);
});

test('the import map hash matches the script text exactly', () => {
  const text = html.match(/<script type="importmap">([\s\S]*?)<\/script>/)[1];
  assert.equal(importMapHash(html), `'sha256-${createHash('sha256').update(text).digest('base64')}'`);
  assert.throws(() => importMapHash('<html></html>'), /import map/);
});

test('the policy names exact origins and has no wildcards or unsafe-inline', () => {
  const csp = buildCsp({ apiUrl: 'https://abc.execute-api.ap-south-1.amazonaws.com', authDomain: 'https://santa-x.auth.ap-south-1.amazoncognito.com', html });
  assert.match(csp, /connect-src 'self' https:\/\/abc\.execute-api\.ap-south-1\.amazonaws\.com https:\/\/santa-x\.auth\.ap-south-1\.amazoncognito\.com;/);
  assert.match(csp, /default-src 'none'/);
  assert.match(csp, /script-src 'self' 'sha256-[A-Za-z0-9+/=]+'/);
  assert.ok(!csp.includes('unsafe-inline') && !csp.includes('unsafe-eval') && !/\*/.test(csp));
});

test('injectCsp puts the meta tag before any script and is idempotent', () => {
  const csp = "default-src 'none'";
  const once = injectCsp(html, csp);
  assert.ok(once.indexOf('Content-Security-Policy') < once.indexOf('<script'));
  assert.equal(injectCsp(once, csp), once);
  assert.equal(once.split('Content-Security-Policy').length, 2);
  assert.throws(() => injectCsp('<html></html>', csp), /charset/);
});

test('missingVendorFiles reports absent files and follows imports inside vendor', () => {
  const dir = mkdtempSync(join(tmpdir(), 'fe-'));
  try {
    cpSync(join(FRONTEND, 'index.html'), join(dir, 'index.html'));
    cpSync(join(FRONTEND, 'app.js'), join(dir, 'app.js'));
    cpSync(join(FRONTEND, 'stage'), join(dir, 'stage'), { recursive: true });
    const before = missingVendorFiles(dir);
    assert.ok(before.includes('vendor/three.module.min.js'));
    assert.ok(before.includes('vendor/jsm/postprocessing/EffectComposer.js'));
    mkdirSync(join(dir, 'vendor/jsm/postprocessing'), { recursive: true });
    writeFileSync(join(dir, 'vendor/three.module.min.js'), 'export default 1');
    for (const f of ['EffectComposer', 'RenderPass', 'UnrealBloomPass', 'OutputPass']) writeFileSync(join(dir, `vendor/jsm/postprocessing/${f}.js`), f === 'RenderPass' ? "import './Pass.js'; export {}" : 'export {}');
    assert.deepEqual(missingVendorFiles(dir), ['vendor/jsm/postprocessing/Pass.js']);
    writeFileSync(join(dir, 'vendor/jsm/postprocessing/Pass.js'), 'export {}');
    assert.deepEqual(missingVendorFiles(dir), []);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('frontend code avoids everything a strict Content-Security-Policy blocks', () => {
  const files = ['app.js', 'index.html', ...readdirSync(join(FRONTEND, 'stage')).map((f) => `stage/${f}`)];
  const banned = [
    [/\beval\s*\(/, 'eval'], [/new\s+Function\s*\(/, 'new Function'], [/\.innerHTML\s*=/, 'innerHTML'], [/insertAdjacentHTML/, 'insertAdjacentHTML'],
    [/setAttribute\(\s*['"]style['"]/, "setAttribute('style')"], [/<[a-z][^>]*\sstyle=/i, 'inline style attribute in markup'],
    [/<[a-z][^>]*\son[a-z]+=/i, 'inline event handler'], [/javascript:/i, 'javascript: URL'], [/new\s+Worker\s*\(/, 'Worker'], [/createObjectURL/, 'blob URL'],
  ];
  for (const f of files) {
    const src = readFileSync(join(FRONTEND, f), 'utf8');
    for (const [re, name] of banned) assert.ok(!re.test(src), `${f} uses ${name}`);
  }
});
