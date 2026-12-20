// Transport-neutral router: used by the Lambda handler and by the local dev server.
import { AppError, badRequest, notFound } from './errors.js';

const routes = [
  ['POST', /^\/groups$/, (s, u, m, b) => s.createGroup(u, b)],
  ['GET', /^\/groups$/, (s, u) => s.listMyGroups(u)],
  ['POST', /^\/groups\/join$/, (s, u, m, b) => s.joinGroup(u, b)],
  ['GET', /^\/groups\/([\w-]+)$/, (s, u, m) => s.getGroup(u, m[1])],
  ['PUT', /^\/groups\/([\w-]+)\/wishlist$/, (s, u, m, b) => s.setWishlist(u, m[1], b)],
  ['POST', /^\/groups\/([\w-]+)\/rules$/, (s, u, m, b) => s.addRule(u, m[1], b)],
  ['DELETE', /^\/groups\/([\w-]+)\/rules\/([\w~-]+)$/, (s, u, m) => s.removeRule(u, m[1], m[2])],
  ['POST', /^\/groups\/([\w-]+)\/draw$/, (s, u, m, b) => s.runDraw(u, m[1], { force: Boolean(b.force) })],
  ['GET', /^\/groups\/([\w-]+)\/my-draw$/, (s, u, m) => s.getMyDraw(u, m[1])],
  ['DELETE', /^\/groups\/([\w-]+)\/members\/([\w-]+)$/, (s, u, m) => s.removeMember(u, m[1], m[2])],
  ['DELETE', /^\/groups\/([\w-]+)$/, (s, u, m) => s.deleteGroup(u, m[1])],
  ['DELETE', /^\/me$/, (s, u) => s.deleteAccount(u)],
];

export async function handleRequest(service, { method, path, body, user }) {
  try {
    if (!user?.id) return { status: 401, body: { code: 'UNAUTHENTICATED', message: 'Sign in first.' } };
    const clean = path.replace(/\/+$/, '') || '/';
    for (const [verb, re, run] of routes) {
      if (verb !== method) continue;
      const m = clean.match(re);
      if (!m) continue;
      let parsed = {};
      if (body) {
        try { parsed = typeof body === 'string' ? JSON.parse(body) : body; } catch { throw badRequest('Request body must be valid JSON.'); }
      }
      return { status: 200, body: await run(service, user, m, parsed) };
    }
    throw notFound('No such route.');
  } catch (e) {
    if (e instanceof AppError) return { status: e.status, body: { code: e.code, message: e.message, details: e.details } };
    console.error('Unhandled error', e); // CloudWatch
    return { status: 500, body: { code: 'INTERNAL', message: 'Something went wrong on our side.' } };
  }
}
