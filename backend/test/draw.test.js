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
