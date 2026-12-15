// Run the whole app locally with no AWS: in-memory DynamoDB stand-in, fake sign-in, and the static frontend.
// Usage: npm run dev (from backend/) then open http://localhost:8787
import http from 'node:http';
import { readFile } from 'node:fs/promises';
import { extname, join, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createService } from '../backend/src/lib/service.js';
import { createMemoryRepo } from '../backend/src/lib/repo-memory.js';
import { handleRequest } from '../backend/src/lib/router.js';

const PORT = Number(process.env.PORT ?? 8787);
const FRONTEND = join(fileURLToPath(new URL('.', import.meta.url)), '..', 'frontend');
const service = createService({ repo: createMemoryRepo() });
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.ico': 'image/x-icon' };

function devUser(header = '') {
  const m = header.match(/^Dev ([a-z0-9-]{1,40}):(.{1,40})$/);
  return m ? { id: m[1], name: decodeURIComponent(m[2]) } : null;
}

http.createServer(async (req, res) => {
  const url = new URL(req.url, `http://${req.headers.host}`);
  if (url.pathname.startsWith('/api/')) {
    let body = '';
    for await (const chunk of req) body += chunk;
    const out = await handleRequest(service, {
      method: req.method, path: url.pathname.slice(4), body: body || undefined, user: devUser(req.headers.authorization),
    });
    res.writeHead(out.status, { 'content-type': 'application/json' });
    return res.end(JSON.stringify(out.body));
  }
  if (url.pathname === '/config.js') {
    res.writeHead(200, { 'content-type': 'text/javascript' });
    return res.end('window.CONFIG = { apiUrl: "/api", devAuth: true };');
  }
  const rel = url.pathname === '/' ? 'index.html' : normalize(url.pathname).replace(/^(\.\.[/\\])+/, '');
  try {
    const file = await readFile(join(FRONTEND, rel));
    res.writeHead(200, { 'content-type': TYPES[extname(rel)] ?? 'application/octet-stream' });
    res.end(file);
  } catch {
    res.writeHead(404).end('Not found');
  }
}).listen(PORT, () => console.log(`Secret Santa, Sorted (local, in-memory) on http://localhost:${PORT}`));
