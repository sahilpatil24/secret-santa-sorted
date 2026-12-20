// Copies three.js and the add-ons the app imports into frontend/vendor, from the npm package.
// Usage: node scripts/vendor-three.mjs [version]     (default 0.170.0, or THREE_VERSION)
// Commit frontend/vendor afterwards: the site has no bundler and loads these files directly through the import map.
import { execFileSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { missingVendorFiles } from '../frontend/build-lib.js';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const frontend = join(root, 'frontend');
const version = process.argv[2] ?? process.env.THREE_VERSION ?? '0.170.0';

const tmp = mkdtempSync(join(tmpdir(), 'three-'));
try {
  execFileSync('npm', ['pack', `three@${version}`, '--silent'], { cwd: tmp, stdio: ['ignore', 'pipe', 'inherit'] });
  const tgz = readdirSync(tmp).find((f) => f.endsWith('.tgz'));
  execFileSync('tar', ['-xzf', tgz], { cwd: tmp });
  const pkg = join(tmp, 'package');
  const vendor = join(frontend, 'vendor');
  rmSync(vendor, { recursive: true, force: true });
  mkdirSync(join(vendor, 'jsm'), { recursive: true });

  for (const f of ['three.module.min.js', 'three.core.min.js']) { // newer releases split the core into a second file
    if (existsSync(join(pkg, 'build', f))) cpSync(join(pkg, 'build', f), join(vendor, f));
  }
  // Add-ons: start from what the app imports, then follow their own relative imports.
  const sources = [join(frontend, 'app.js'), ...readdirSync(join(frontend, 'stage')).map((f) => join(frontend, 'stage', f))];
  const wanted = new Set();
  for (const file of sources) for (const m of readFileSync(file, 'utf8').matchAll(/from\s*['"]three\/addons\/([^'"]+)['"]/g)) wanted.add(m[1]);
  const queue = [...wanted];
  const done = new Set();
  while (queue.length) {
    const rel = queue.pop();
    if (done.has(rel)) continue;
    done.add(rel);
    const src = join(pkg, 'examples', 'jsm', rel);
    if (!existsSync(src)) throw new Error(`three@${version} has no examples/jsm/${rel}`);
    mkdirSync(dirname(join(vendor, 'jsm', rel)), { recursive: true });
    cpSync(src, join(vendor, 'jsm', rel));
    for (const m of readFileSync(src, 'utf8').matchAll(/from\s*['"](\.[^'"]+)['"]/g)) queue.push(join(dirname(rel), m[1]).replace(/\\/g, '/'));
  }
  cpSync(join(pkg, 'LICENSE'), join(vendor, 'LICENSE-three.txt'));
  writeFileSync(join(vendor, 'VERSION.txt'), `three@${version}\nCopied by scripts/vendor-three.mjs\n`);

  const missing = missingVendorFiles(frontend);
  if (missing.length) throw new Error(`Still missing: ${missing.join(', ')}`);
  console.log(`Vendored three@${version}: ${done.size} add-on files + core into frontend/vendor`);
} finally {
  rmSync(tmp, { recursive: true, force: true });
}
