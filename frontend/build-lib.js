// Build-time helpers for Amplify (pure functions, tested in backend/test/frontend-build.test.js).
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join, dirname, resolve, relative } from 'node:path';

const httpsOrigin = (value, name) => {
  let u;
  try { u = new URL(value); } catch { throw new Error(`${name} is not a valid URL: ${value}`); }
  if (u.protocol !== 'https:') throw new Error(`${name} must start with https:// (got ${value})`);
  return u.origin;
};

/** Reads the settings Amplify provides as environment variables. */
export function buildConfig(env) {
  const need = (k) => { if (!env[k]) throw new Error(`Missing environment variable ${k}`); return env[k]; };
  const apiUrl = need('API_URL').replace(/\/+$/, '');
  const authDomain = need('COGNITO_DOMAIN').replace(/\/+$/, '');
  httpsOrigin(apiUrl, 'API_URL'); httpsOrigin(authDomain, 'COGNITO_DOMAIN');
  return { apiUrl, authDomain, clientId: need('USER_POOL_CLIENT_ID'), devAuth: false };
}

/** CSP hash of the inline import map, which must match the script text byte for byte. */
export function importMapHash(html) {
  const m = html.match(/<script type="importmap">([\s\S]*?)<\/script>/);
  if (!m) throw new Error('index.html has no inline import map');
  return `'sha256-${createHash('sha256').update(m[1]).digest('base64')}'`;
}

export function buildCsp({ apiUrl, authDomain, html }) {
  return [
    "default-src 'none'",
    `script-src 'self' ${importMapHash(html)}`,
    "style-src 'self' https://fonts.googleapis.com",
    'font-src https://fonts.gstatic.com',
    "img-src 'self' data:",
    `connect-src 'self' ${httpsOrigin(apiUrl, 'API_URL')} ${httpsOrigin(authDomain, 'COGNITO_DOMAIN')}`,
    "base-uri 'none'",
    "form-action 'self'",
    "object-src 'none'",
  ].join('; ');
}

/** Puts the policy in a <meta> tag straight after the charset tag (before any script). Safe to run twice. */
export function injectCsp(html, csp) {
  const cleaned = html.replace(/\s*<meta http-equiv="Content-Security-Policy"[^>]*>/g, '');
  const charset = '<meta charset="utf-8">';
  if (cleaned.split(charset).length !== 2) throw new Error('index.html must contain exactly one <meta charset="utf-8">');
  return cleaned.replace(charset, `${charset}\n  <meta http-equiv="Content-Security-Policy" content="${csp}">`);
}

/** Every file the page needs from vendor/ (three.js and its add-ons), following imports. Returns the missing ones. */
export function missingVendorFiles(frontendDir) {
  const html = readFileSync(join(frontendDir, 'index.html'), 'utf8');
  const map = JSON.parse(html.match(/<script type="importmap">([\s\S]*?)<\/script>/)[1]).imports;
  const resolveBare = (spec) => {
    if (map[spec]) return resolve(frontendDir, map[spec]);
    const prefix = Object.keys(map).find((k) => k.endsWith('/') && spec.startsWith(k));
    return prefix ? resolve(frontendDir, map[prefix] + spec.slice(prefix.length)) : null;
  };
  const importsOf = (src) => [...src.matchAll(/(?:from|import)\s*["']([^"']+)["']/g)].map((m) => m[1]);
  const sources = [join(frontendDir, 'app.js'), ...readdirSync(join(frontendDir, 'stage')).filter((f) => f.endsWith('.js')).map((f) => join(frontendDir, 'stage', f))];
  const queue = []; const missing = new Set(); const seen = new Set();
  for (const file of sources) {
    for (const spec of importsOf(readFileSync(file, 'utf8'))) {
      if (spec.startsWith('.') || spec.startsWith('/')) continue;
      const target = resolveBare(spec);
      if (target) queue.push(target); else missing.add(`(no import map entry for "${spec}")`);
    }
  }
  while (queue.length) {
    const file = queue.pop();
    if (seen.has(file)) continue;
    seen.add(file);
    if (!existsSync(file)) { missing.add(relative(frontendDir, file).replace(/\\/g, '/')); continue; }
    for (const spec of importsOf(readFileSync(file, 'utf8'))) {
      if (spec.startsWith('.')) queue.push(resolve(dirname(file), spec));
      else { const t = resolveBare(spec); if (t) queue.push(t); }
    }
  }
  return [...missing].sort();
}
