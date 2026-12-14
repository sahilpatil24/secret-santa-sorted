import test from 'node:test';
import assert from 'node:assert/strict';
import { createService } from '../src/lib/service.js';
import { createMemoryRepo } from '../src/lib/repo-memory.js';
import { handleRequest } from '../src/lib/router.js';
import { seededRng } from '../src/lib/draw.js';

const U = (id) => ({ id, name: id.toUpperCase() });

async function setup(n = 6, seed = 42) {
  const repo = createMemoryRepo();
  const svc = createService({ repo, rng: seededRng(seed) });
  const { groupId, joinCode } = await svc.createGroup(U('org'), { name: 'Office Santa', budget: 1000, currency: 'inr' });
  const users = ['org'];
  for (let i = 1; i < n; i++) {
    const id = `p${i}`;
    await svc.joinGroup(U(id), { joinCode });
    users.push(id);
  }
  return { repo, svc, groupId, joinCode, users };
}

const readAll = async (svc, groupId, users) => {
  const m = new Map();
  for (const u of users) m.set(u, (await svc.getMyDraw(U(u), groupId)).recipient.displayName);
  return m;
};

test('create, join, wishlist, draw, everyone sees exactly one recipient', async () => {
  const { svc, groupId, users } = await setup(6);
  await svc.setWishlist(U('p1'), groupId, { items: ['Tea set', 'Socks'], note: 'No scented things' });
  assert.deepEqual(await svc.runDraw(U('org'), groupId), { status: 'drawn', participants: 6 });
  const got = await readAll(svc, groupId, users);
  assert.equal(new Set(got.values()).size, 6);
  for (const [u, r] of got) assert.notEqual(r, u.toUpperCase());
});

test('wishlist reaches only the person who drew them', async () => {
  const { svc, groupId, users } = await setup(5);
  await svc.setWishlist(U('p1'), groupId, { items: ['Tea set'], note: '' });
  await svc.runDraw(U('org'), groupId);
  let seen = 0;
  for (const u of users) {
    const d = await svc.getMyDraw(U(u), groupId);
    if (d.recipient.displayName === 'P1') { assert.deepEqual(d.recipient.wishlist.items, ['Tea set']); seen++; }
  }
  assert.equal(seen, 1);
});

test('no endpoint exposes assignments to the organizer or in group view', async () => {
  const { svc, repo, groupId, users } = await setup(6);
  await svc.runDraw(U('org'), groupId);
  const view = JSON.stringify(await svc.getGroup(U('org'), groupId));
  assert.ok(!view.includes('recipientId') && !view.includes('ASSIGN'));
  const all = [...await readAll(svc, groupId, users)];
  // organizer's own draw names only one person
  assert.equal((await svc.getMyDraw(U('org'), groupId)).recipient.displayName, all.find(([u]) => u === 'org')[1]);
  // router has no route for reading someone else's assignment
  const res = await handleRequest(svc, { method: 'GET', path: `/groups/${groupId}/my-draw/p1`, user: U('org') });
  assert.equal(res.status, 404);
  assert.ok(repo._dump().length > 0);
});

test('non-members are refused', async () => {
  const { svc, groupId } = await setup(4);
  await assert.rejects(svc.getGroup(U('stranger'), groupId), { status: 403 });
  await assert.rejects(svc.getMyDraw(U('stranger'), groupId), { status: 403 });
});

test('only the organizer can draw or add rules', async () => {
  const { svc, groupId } = await setup(4);
  await assert.rejects(svc.runDraw(U('p1'), groupId), { status: 403 });
  await assert.rejects(svc.addRule(U('p1'), groupId, { a: 'org', b: 'p1' }), { status: 403 });
});

test('rules are respected across many draws (couples and a one-way rule)', async () => {
  const { svc, groupId, users } = await setup(8);
  await svc.addRule(U('org'), groupId, { a: 'org', b: 'p1' });
  await svc.addRule(U('org'), groupId, { a: 'p2', b: 'p3' });
  await svc.addRule(U('org'), groupId, { a: 'p4', b: 'p5', directed: true });
  for (let i = 0; i < 40; i++) {
    await svc.runDraw(U('org'), groupId, { force: true });
    const got = await readAll(svc, groupId, users);
    assert.notEqual(got.get('org'), 'P1');
    assert.notEqual(got.get('p1'), 'ORG');
    assert.notEqual(got.get('p2'), 'P3');
    assert.notEqual(got.get('p3'), 'P2');
    assert.notEqual(got.get('p4'), 'P5');
  }
});

test('impossible rules give a clear error naming the people and leave the group open', async () => {
  const { svc, groupId } = await setup(4);
  for (const x of ['p1', 'p2', 'p3']) await svc.addRule(U('org'), groupId, { a: 'org', b: x });
  await assert.rejects(svc.runDraw(U('org'), groupId), (e) => e.status === 422 && e.code === 'NO_VALID_DRAW' && /ORG/.test(e.message));
  assert.equal((await svc.getGroup(U('org'), groupId)).status, 'open');
});

test('cannot draw twice without force, and cannot join after the draw', async () => {
  const { svc, groupId, joinCode } = await setup(4);
  await svc.runDraw(U('org'), groupId);
  await assert.rejects(svc.runDraw(U('org'), groupId), { code: 'DRAW_ALREADY_RUN' });
  await assert.rejects(svc.joinGroup(U('late'), { joinCode }), { code: 'DRAW_ALREADY_RUN' });
  await svc.runDraw(U('org'), groupId, { force: true });
});

test('late dropout: repaired quietly, few changes, no one else notified', async () => {
  const { svc, groupId, users } = await setup(8, 11);
  await svc.runDraw(U('org'), groupId);
  const before = await readAll(svc, groupId, users);
  const res = await svc.removeMember(U('p3'), groupId, 'p3');
  assert.equal(res.status, 'drawn');
  const rest = users.filter((u) => u !== 'p3');
  const after = await readAll(svc, groupId, rest);
  assert.equal(new Set(after.values()).size, 7);
  assert.ok(![...after.values()].includes('P3'));
  let notified = 0;
  for (const u of rest) {
    const d = await svc.getMyDraw(U(u), groupId);
    if (d.notice) notified++;
    else assert.equal(after.get(u), before.get(u));
  }
  assert.equal(notified, res.reassigned);
  assert.ok(notified >= 1 && notified <= 4);
  await assert.rejects(svc.getMyDraw(U('p3'), groupId), { status: 403 });
});

test('dropout response does not say who changed', async () => {
  const { svc, groupId } = await setup(6, 5);
  await svc.runDraw(U('org'), groupId);
  const res = await svc.removeMember(U('org'), groupId, 'p2');
  assert.deepEqual(Object.keys(res).sort(), ['reassigned', 'status']);
});

test('organizer can remove someone; others cannot; organizer cannot leave', async () => {
  const { svc, groupId } = await setup(5);
  await assert.rejects(svc.removeMember(U('p1'), groupId, 'p2'), { status: 403 });
  await assert.rejects(svc.removeMember(U('org'), groupId, 'org'), { code: 'ORGANIZER_CANNOT_LEAVE' });
  await svc.removeMember(U('org'), groupId, 'p2');
  assert.equal((await svc.getGroup(U('org'), groupId)).members.length, 4);
});

test('leaving before the draw removes the person and their rules', async () => {
  const { svc, groupId } = await setup(5);
  await svc.addRule(U('org'), groupId, { a: 'p1', b: 'p2' });
  await svc.removeMember(U('p1'), groupId, 'p1');
  const g = await svc.getGroup(U('org'), groupId);
  assert.equal(g.rules.length, 0);
  assert.equal(g.members.length, 4);
});

test('if no repair exists the draw resets to open with a reason', async () => {
  const { svc, groupId } = await setup(3);
  await svc.runDraw(U('org'), groupId);
  const res = await svc.removeMember(U('p1'), groupId, 'p1');
  assert.equal(res.status, 'open');
  const g = await svc.getGroup(U('org'), groupId);
  assert.equal(g.status, 'open');
  assert.match(g.resetReason, /fewer than 3/);
  await assert.rejects(svc.getMyDraw(U('org'), groupId), { status: 404 });
});

test('input validation', async () => {
  const svc = createService({ repo: createMemoryRepo() });
  await assert.rejects(svc.createGroup(U('a'), { name: '', budget: 10 }), { status: 400 });
  await assert.rejects(svc.createGroup(U('a'), { name: 'x', budget: -5 }), { status: 400 });
  await assert.rejects(svc.createGroup(U('a'), { name: 'x', budget: 5, currency: 'rupees' }), { status: 400 });
  await assert.rejects(svc.joinGroup(U('a'), { joinCode: 'ZZZZZZ' }), { status: 404 });
});

test('router: auth required, JSON errors, unknown routes', async () => {
  const { svc } = await setup(3);
  assert.equal((await handleRequest(svc, { method: 'GET', path: '/groups', user: null })).status, 401);
  assert.equal((await handleRequest(svc, { method: 'POST', path: '/groups', body: '{bad', user: U('a') })).status, 400);
  assert.equal((await handleRequest(svc, { method: 'GET', path: '/nope', user: U('a') })).status, 404);
});
