// Run by Amplify at build time (see amplify.yml). From environment variables it writes config.js, adds a
// Content-Security-Policy to index.html with the exact API and sign-in origins, and checks that the vendored
// three.js files are present (a missing file would otherwise give a blank page).
// Set DISABLE_CSP=1 in Amplify to switch the policy off if it ever blocks something legitimate.
import { readFileSync, writeFileSync } from 'node:fs';
import { buildConfig, buildCsp, injectCsp, missingVendorFiles } from './build-lib.js';

try {
  const missing = missingVendorFiles('.');
  if (missing.length) throw new Error(`These files are missing from frontend/vendor, so the 3D scene cannot load:\n  ${missing.join('\n  ')}\nRun: node scripts/vendor-three.mjs   (see docs/setup.md), commit frontend/vendor, and redeploy.`);

  const cfg = buildConfig(process.env);
  writeFileSync('config.js', `window.CONFIG = ${JSON.stringify(cfg)};\n`);
  console.log('config.js written');

  if (process.env.DISABLE_CSP === '1') {
    console.log('DISABLE_CSP=1: not adding a Content-Security-Policy');
  } else {
    const html = readFileSync('index.html', 'utf8');
    writeFileSync('index.html', injectCsp(html, buildCsp({ apiUrl: cfg.apiUrl, authDomain: cfg.authDomain, html })));
    console.log('Content-Security-Policy added to index.html');
  }
} catch (e) {
  console.error(e.message);
  process.exit(1);
}
