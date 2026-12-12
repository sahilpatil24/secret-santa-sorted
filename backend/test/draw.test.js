import test from 'node:test';
import assert from 'node:assert/strict';
import { drawAssignments, repairAfterLeave, validateAssignment, hasSwaps, seededRng } from '../src/lib/draw.js';

const ids = (n) => Array.from({ length: n }, (_, i) => `u${i}`);
const rulesToAllowed = (pairs) => {
  const bad = new Set(pairs.flatMap(([a, b]) => [`${a}>${b}`, `${b}>${a}`]));
  return (g, r) => !bad.has(`${g}>${r}`);
};

test('valid draw for many seeds, no self gifts, everyone gives and receives once', () => {
  const people = ids(12);
  const allowed = rulesToAllowed([['u0', 'u1'], ['u2', 'u3'], ['u4', 'u5']]);
  for (let seed = 1; seed <= 200; seed++) {
    const res = drawAssignments(people, allowed, { rng: seededRng(seed) });
    assert.ok(res.ok);
    assert.ok(validateAssignment(people, res.assignment, allowed));
  }
});

test('avoids two-person swaps when possible', () => {
  const people = ids(6);
  for (let seed = 1; seed <= 100; seed++) {
    const res = drawAssignments(people, () => true, { rng: seededRng(seed) });
    assert.equal(hasSwaps(res.assignment), false);
  }
});

test('three people: only a 3-cycle is possible and it works', () => {
  const res = drawAssignments(ids(3), () => true, { rng: seededRng(7) });
  assert.ok(res.ok);
  assert.equal(hasSwaps(res.assignment), false);
});

test('rejects fewer than three people', () => {
  assert.equal(drawAssignments(ids(2), () => true).reason, 'TOO_FEW');
});

test('impossible rules report who is stuck', () => {
  const people = ids(4);
  // u0 may not give to anyone.
  const allowed = (g) => g !== 'u0';
  const res = drawAssignments(people, allowed);
  assert.equal(res.ok, false);
  assert.ok(res.stuck.includes('u0'));
});

test('Hall violation without a lone blocked person is detected', () => {
  const people = ids(5);
  // u0, u1 and u2 can only give to u3 or u4 (2 options for 3 givers).
  const allowed = (g, r) => !(['u0', 'u1', 'u2'].includes(g) && ['u0', 'u1', 'u2'].includes(r));
  const res = drawAssignments(people, allowed);
  assert.equal(res.ok, false);
  assert.deepEqual([...res.stuck].sort(), ['u0', 'u1', 'u2']);
});

test('directed rules are respected one way only', () => {
  const people = ids(4);
  const allowed = (g, r) => !(g === 'u0' && r === 'u1');
  for (let seed = 1; seed <= 100; seed++) {
    const res = drawAssignments(people, allowed, { rng: seededRng(seed) });
    assert.notEqual(res.assignment.get('u0'), 'u1');
  }
});

test('repair after dropout stays valid and changes few assignments', () => {
  const people = ids(10);
  const allowed = rulesToAllowed([['u0', 'u1'], ['u2', 'u3']]);
  let totalChanged = 0;
  let runs = 0;
  for (let seed = 1; seed <= 300; seed++) {
    const rng = seededRng(seed);
    const { assignment } = drawAssignments(people, allowed, { rng });
    const leaver = people[seed % people.length];
    const res = repairAfterLeave(assignment, leaver, allowed, { rng });
    assert.ok(res.ok, `seed ${seed}`);
    const rest = people.filter((p) => p !== leaver);
    assert.ok(validateAssignment(rest, res.assignment, allowed));
    assert.ok(!res.assignment.has(leaver));
    // Anyone not listed as changed keeps their original recipient.
    for (const g of rest) if (!res.changed.includes(g)) assert.equal(res.assignment.get(g), assignment.get(g));
    totalChanged += res.changed.length;
    runs++;
  }
  assert.ok(totalChanged / runs < 3, `average changed ${totalChanged / runs}`);
});

test('repair when leaver and their giver were swapped partners', () => {
  const people = ids(5);
  const assignment = new Map([['u0', 'u1'], ['u1', 'u0'], ['u2', 'u3'], ['u3', 'u4'], ['u4', 'u2']]);
  const res = repairAfterLeave(assignment, 'u1', () => true, { rng: seededRng(3) });
  assert.ok(res.ok);
  assert.ok(validateAssignment(['u0', 'u2', 'u3', 'u4'], res.assignment, () => true));
});

test('repair reports failure when the group becomes too small', () => {
  const assignment = new Map([['a', 'b'], ['b', 'c'], ['c', 'a']]);
  assert.equal(repairAfterLeave(assignment, 'a', () => true).reason, 'TOO_FEW');
});

test('scales: 500 people with many rules draws quickly', () => {
  const people = ids(500);
  const pairs = [];
  for (let i = 0; i < 500; i += 2) pairs.push([`u${i}`, `u${i + 1}`]);
  const allowed = rulesToAllowed(pairs);
  const t = Date.now();
  const res = drawAssignments(people, allowed);
  assert.ok(res.ok);
  assert.ok(Date.now() - t < 3000);
});
