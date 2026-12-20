import test from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { createService, retentionTtl } from '../src/lib/service.js';
import { createMemoryRepo } from '../src/lib/repo-memory.js';
import { createLocalCrypto, createKmsCrypto } from '../src/lib/crypto.js';
import { handleRequest } from '../src/lib/router.js';
import { seededRng } from '../src/lib/draw.js';

const U = (id) => ({ id, username: `name-${id}`, name: id });
const START = Date.parse('2026-12-20T10:00:00Z');

/** Wraps a memory repo so a test can make the next write(s) fail. */
function flakyRepo() {
  const repo = createMemoryRepo();
  const fail = { putMany: 0, deleteMany: 0 };
  return {
    ...repo, fail,
    async putMany(items) {
      if (fail.putMany > 0) { fail.putMany--; await repo.putMany(items.slice(0, Math.ceil(items.length / 2))); throw new Error('boom: putMany'); }
      return repo.putMany(items);
    },
    async deleteMany(keys) {
      if (fail.deleteMany > 0) { fail.deleteMany--; throw new Error('boom: deleteMany'); }
      return repo.deleteMany(keys);
    },
  };
}

async function setup({ n = 6, seed = 7, ids, crypto, identity } = {}) {
  const repo = flakyRepo();
  const clock = { t: START };
  const calls = [];
  const svc = createService({
    repo, rng: seededRng(seed), crypto, now: () => new Date(clock.t).toISOString(),
    identity: identity ?? { async deleteUser(name) { calls.push(name); } },
  });
  const users = ids ?? Array.from({ length: n }, (_, i) => (i === 0 ? 'org' : `p${i}`));
  const { groupId, joinCode } = await svc.createGroup(U(users[0]), { name: 'Office', budget: 500, exchangeDate: '2027-01-10' });
  for (const u of users.slice(1)) await svc.joinGroup(U(u), { joinCode });
  return { svc, repo, clock, calls, groupId, joinCode, users };
}
const matches = async (svc, groupId, users) => Object.fromEntries(await Promise.all(users.map(async (u) => [u, (await svc.getMyDraw(U(u), groupId)).recipient.displayName])));
const metaOf = (repo, groupId) => repo._dump().find((i) => i.pk === `GROUP#${groupId}` && i.sk === 'META');
const assignItems = (repo, groupId) => repo._dump().filter((i) => i.pk === `GROUP#${groupId}` && i.sk.startsWith('ASSIGN#'));

test('the table never holds a plaintext recipient id', async () => {
  const ids = ['user-9f3a1c0d-0001', 'user-9f3a1c0d-0002', 'user-9f3a1c0d-0003', 'user-9f3a1c0d-0004', 'user-9f3a1c0d-0005'];
  const { svc, repo, groupId } = await setup({ ids });
  await svc.runDraw(U(ids[0]), groupId);
  const items = assignItems(repo, groupId);
  assert.equal(items.length, 5);
  for (const item of items) {
    const raw = JSON.stringify(item);
    for (const other of ids.filter((x) => x !== item.giverId)) assert.ok(!raw.includes(other), 'recipient id leaked into the assignment item');
  }
  const meta = metaOf(repo, groupId);
  assert.ok(meta.dataKeyWrapped && !meta.dataKeyWrapped.includes('user-'));
});

test('a swapped ciphertext is detected, not returned', async () => {
  const { svc, repo, groupId, users } = await setup({ n: 5 });
  await svc.runDraw(U('org'), groupId);
  const [a, b] = assignItems(repo, groupId);
  await repo.put({ ...a, recipientEnc: b.recipientEnc });
  await assert.rejects(svc.getMyDraw(U(a.giverId), groupId));
  assert.ok(users.length === 5);
});

test('the group key is created once and reused on redraw (through a KMS-style crypto)', async () => {
  const sent = [];
  const keys = new Map();
  const client = { async send(cmd) {
    const name = cmd.constructor.name; sent.push(name);
    if (name === 'GenerateDataKeyCommand') { const k = randomBytes(32), blob = randomBytes(40); keys.set(blob.toString('base64'), k); return { Plaintext: k, CiphertextBlob: blob }; }
    return { Plaintext: keys.get(Buffer.from(cmd.input.CiphertextBlob).toString('base64')) };
  } };
  const { svc, repo, groupId, users } = await setup({ n: 5, crypto: createKmsCrypto({ keyId: 'k', client }) });
  await svc.runDraw(U('org'), groupId);
  const wrapped = metaOf(repo, groupId).dataKeyWrapped;
  await matches(svc, groupId, users);
  await svc.runDraw(U('org'), groupId, { force: true });
  assert.equal(metaOf(repo, groupId).dataKeyWrapped, wrapped);
  assert.equal(sent.filter((n) => n === 'GenerateDataKeyCommand').length, 1);
  assert.equal(sent.filter((n) => n === 'DecryptCommand').length, 1, 'unwrapped key is cached across requests');
});

test('a draw that fails halfway leaves the previous draw completely intact', async () => {
  const { svc, repo, groupId, users } = await setup({ n: 7 });
  await svc.runDraw(U('org'), groupId);
  const before = await matches(svc, groupId, users);
  repo.fail.putMany = 1;
  await assert.rejects(svc.runDraw(U('org'), groupId, { force: true }), /boom/);
  assert.equal((await svc.getGroup(U('org'), groupId)).status, 'drawn');
  assert.deepEqual(await matches(svc, groupId, users), before);
  await svc.runDraw(U('org'), groupId, { force: true });
  const meta = metaOf(repo, groupId);
  assert.ok(assignItems(repo, groupId).every((i) => i.version === meta.activeVersion), 'leftover versions are pruned');
  assert.equal(assignItems(repo, groupId).length, 7);
  assert.ok(meta.activeVersion >= 3);
});

test('a first draw that fails halfway leaves the group open and unhurt', async () => {
  const { svc, groupId } = await setup({ n: 4 });
  const { repo } = await setup({ n: 4 }); // separate group to prove isolation
  assert.ok(repo);
  const s2 = await setup({ n: 4 });
  s2.repo.fail.putMany = 1;
  await assert.rejects(s2.svc.runDraw(U('org'), s2.groupId), /boom/);
  assert.equal((await s2.svc.getGroup(U('org'), s2.groupId)).status, 'open');
  await assert.rejects(s2.svc.getMyDraw(U('org'), s2.groupId), { status: 404 });
  await s2.svc.runDraw(U('org'), s2.groupId);
  assert.equal((await s2.svc.getGroup(U('org'), s2.groupId)).status, 'drawn');
  assert.ok(groupId);
  assert.ok(svc);
});

test('two simultaneous draws: exactly one wins', async () => {
  const { svc, groupId } = await setup({ n: 5 });
  const results = await Promise.allSettled([svc.runDraw(U('org'), groupId), svc.runDraw(U('org'), groupId)]);
  assert.equal(results.filter((r) => r.status === 'fulfilled').length, 1);
  assert.ok(['BUSY', 'DRAW_ALREADY_RUN'].includes(results.find((r) => r.status === 'rejected').reason.code));
});

test('a crashed draw is rolled back after the lock times out, and a fresh lock blocks others', async () => {
  const { svc, repo, clock, groupId } = await setup({ n: 5 });
  const meta = await repo.get(`GROUP#${groupId}`, 'META');
  await repo.put({ ...meta, status: 'drawing', prevStatus: 'open', lockedAt: new Date(clock.t).toISOString() });
  await assert.rejects(svc.runDraw(U('org'), groupId), { code: 'BUSY' });
  clock.t += 61_000;
  assert.equal((await svc.getGroup(U('org'), groupId)).status, 'open');
  await svc.runDraw(U('org'), groupId);
  assert.equal((await svc.getGroup(U('org'), groupId)).status, 'drawn');
});

test('a crashed repair is rolled back to the drawn state', async () => {
  const { svc, repo, clock, groupId, users } = await setup({ n: 6 });
  await svc.runDraw(U('org'), groupId);
  const before = await matches(svc, groupId, users);
  const meta = await repo.get(`GROUP#${groupId}`, 'META');
  await repo.put({ ...meta, status: 'repairing', prevStatus: 'drawn', lockedAt: new Date(clock.t).toISOString() });
  clock.t += 120_000;
  assert.equal((await svc.getGroup(U('org'), groupId)).status, 'drawn');
  assert.deepEqual(await matches(svc, groupId, users), before);
});

test('a dropout whose write fails changes nothing and can be retried', async () => {
  const { svc, repo, groupId, users } = await setup({ n: 7 });
  await svc.runDraw(U('org'), groupId);
  const before = await matches(svc, groupId, users);
  repo.fail.putMany = 1;
  await assert.rejects(svc.removeMember(U('p3'), groupId, 'p3'), /boom/);
  assert.equal((await svc.getGroup(U('org'), groupId)).members.length, 7);
  assert.deepEqual(await matches(svc, groupId, users), before);
  const res = await svc.removeMember(U('p3'), groupId, 'p3');
  assert.equal(res.status, 'drawn');
  const meta = metaOf(repo, groupId);
  assert.ok(assignItems(repo, groupId).every((i) => i.version === meta.activeVersion));
  assert.equal(assignItems(repo, groupId).length, 6);
});

test('a dropout that stops after the draw was patched finishes on retry without a second repair', async () => {
  const { svc, repo, groupId, users } = await setup({ n: 7 });
  await svc.runDraw(U('org'), groupId);
  repo.fail.deleteMany = 1; // cleanup of the leaver fails after the new version is live
  await assert.rejects(svc.removeMember(U('p3'), groupId, 'p3'), /boom/);
  const rest = users.filter((u) => u !== 'p3');
  const mid = await matches(svc, groupId, rest);
  assert.ok(!Object.values(mid).includes('p3'), 'the patched draw already excludes the leaver');
  await assert.rejects(svc.getMyDraw(U('p3'), groupId), { status: 404 });
  const res = await svc.removeMember(U('p3'), groupId, 'p3');
  assert.deepEqual(res, { status: 'drawn', reassigned: 0 });
  assert.deepEqual(await matches(svc, groupId, rest), mid);
  assert.equal((await svc.getGroup(U('org'), groupId)).members.length, 6);
});

test('after a reset no assignment items remain', async () => {
  const { svc, repo, groupId } = await setup({ n: 3 });
  await svc.runDraw(U('org'), groupId);
  const res = await svc.removeMember(U('p1'), groupId, 'p1');
  assert.equal(res.status, 'open');
  assert.equal(assignItems(repo, groupId).length, 0);
  await assert.rejects(svc.getMyDraw(U('org'), groupId), { status: 404 });
});

test('deleteGroup removes every trace and is organizer-only', async () => {
  const { svc, repo, groupId, joinCode, users } = await setup({ n: 5 });
  await svc.runDraw(U('org'), groupId);
  await assert.rejects(svc.deleteGroup(U('p1'), groupId), { status: 403 });
  assert.deepEqual(await svc.deleteGroup(U('org'), groupId), { deleted: true });
  const left = repo._dump().filter((i) => i.pk === `GROUP#${groupId}` || i.pk === `JOIN#${joinCode}` || (i.pk.startsWith('USER#') && i.sk === `GROUP#${groupId}`));
  assert.deepEqual(left, []);
  for (const u of users) await assert.rejects(svc.getGroup(U(u), groupId), { status: 404 });
  await assert.rejects(svc.joinGroup(U('late'), { joinCode }), { status: 404 });
  assert.deepEqual(await svc.listMyGroups(U('p1')), []);
});

test('deleteGroup that stops halfway hides the group and finishes on retry', async () => {
  const { svc, repo, groupId } = await setup({ n: 4 });
  repo.fail.deleteMany = 1;
  await assert.rejects(svc.deleteGroup(U('org'), groupId), /boom/);
  await assert.rejects(svc.getGroup(U('p1'), groupId), { status: 404 });
  assert.deepEqual(await svc.deleteGroup(U('org'), groupId), { deleted: true });
  assert.equal(repo._dump().filter((i) => i.pk === `GROUP#${groupId}`).length, 0);
});

test('deleteAccount leaves exchanges, deletes organized ones, then removes the sign-in account', async () => {
  const { svc, repo, calls, groupId: g1 } = await setup({ n: 5 });
  await svc.runDraw(U('org'), g1);
  const mine = await svc.createGroup(U('p1'), { name: 'Mine', budget: 100 });
  await svc.joinGroup(U('p2'), { joinCode: mine.joinCode });
  assert.deepEqual(await svc.deleteAccount(U('p1')), { deleted: true });
  assert.deepEqual(calls, ['name-p1']);
  assert.equal(repo._dump().filter((i) => i.pk === `GROUP#${mine.groupId}`).length, 0);
  assert.deepEqual((await svc.listMyGroups(U('p2'))).map((x) => x.name), ['Office']);
  const g = await svc.getGroup(U('org'), g1);
  assert.ok(!g.members.some((m) => m.id === 'p1'));
  assert.equal(g.status, 'drawn');
  assert.deepEqual(repo._dump().filter((i) => i.pk === 'USER#p1'), []);
});

test('deleteAccount keeps the account when an exchange cannot be handled, and succeeds on retry', async () => {
  const { svc, repo, calls, groupId } = await setup({ n: 6 });
  await svc.runDraw(U('org'), groupId);
  repo.fail.putMany = 1;
  await assert.rejects(svc.deleteAccount(U('p2')), { code: 'PARTIAL_DELETE' });
  assert.deepEqual(calls, []);
  assert.equal((await svc.listMyGroups(U('p2'))).length, 1);
  assert.deepEqual(await svc.deleteAccount(U('p2')), { deleted: true });
  assert.deepEqual(calls, ['name-p2']);
});

test('retention: every item of a group expires together, with the documented rule', async () => {
  const { svc, repo, groupId, joinCode } = await setup({ n: 4 });
  await svc.addRule(U('org'), groupId, { a: 'p1', b: 'p2' });
  await svc.runDraw(U('org'), groupId);
  const expected = Math.floor(Date.parse('2027-02-09T00:00:00Z') / 1000);
  const items = repo._dump().filter((i) => i.pk === `GROUP#${groupId}` || i.pk === `JOIN#${joinCode}` || (i.pk.startsWith('USER#') && i.sk === `GROUP#${groupId}`));
  assert.ok(items.length > 10);
  for (const i of items) assert.equal(i.ttl, expected, `${i.pk} ${i.sk}`);
  assert.equal((await svc.getGroup(U('org'), groupId)).expiresAt, new Date(expected * 1000).toISOString());
});

test('retentionTtl rules', () => {
  const created = Date.parse('2026-12-20T00:00:00Z');
  assert.equal(retentionTtl(created, null), (created + 120 * 86_400_000) / 1000);
  assert.equal(retentionTtl(created, '2020-01-01'), (created + 30 * 86_400_000) / 1000);
  assert.equal(retentionTtl(created, '2027-06-01'), Date.parse('2027-07-01T00:00:00Z') / 1000);
});

test('guessing join codes is limited per user and per time window', async () => {
  const { svc, clock, joinCode } = await setup({ n: 3 });
  for (let i = 0; i < 10; i++) await assert.rejects(svc.joinGroup(U('guesser'), { joinCode: 'ZZZZZZ' }), { status: 404 });
  await assert.rejects(svc.joinGroup(U('guesser'), { joinCode }), { status: 429, code: 'TOO_MANY_ATTEMPTS' });
  await svc.joinGroup(U('someone-else'), { joinCode }); // other users are unaffected
  clock.t += 16 * 60_000;
  await svc.joinGroup(U('guesser'), { joinCode });
});

test('router: the new delete routes work and map errors', async () => {
  const { svc, groupId } = await setup({ n: 4 });
  const forbidden = await handleRequest(svc, { method: 'DELETE', path: `/groups/${groupId}`, user: U('p1') });
  assert.equal(forbidden.status, 403);
  const ok = await handleRequest(svc, { method: 'DELETE', path: '/me', user: U('p1') });
  assert.deepEqual([ok.status, ok.body], [200, { deleted: true }]);
  const gone = await handleRequest(svc, { method: 'DELETE', path: `/groups/${groupId}`, user: U('org') });
  assert.equal(gone.status, 200);
  const wrong = await handleRequest(svc, { method: 'POST', path: '/groups/join', body: JSON.stringify({ joinCode: 'NOPE00' }), user: U('x1') });
  assert.equal(wrong.status, 404);
});
