// Pure draw logic. No I/O, so it is easy to test.
//
// A draw is a perfect matching in a bipartite graph: every person appears once as a giver
// and once as a recipient, and an edge giver -> recipient exists when that gift is allowed.
// Kuhn's augmenting-path algorithm finds a maximum matching; a perfect one means a valid draw.
import { randomBytes } from 'node:crypto';

// Reads random bytes in 4 KB blocks: one randomBytes call per number made large draws slow.
export const secureRng = () => {
  let buf = randomBytes(4096);
  let pos = 0;
  return () => {
    if (pos + 4 > buf.length) { buf = randomBytes(4096); pos = 0; }
    const v = buf.readUInt32LE(pos) / 2 ** 32;
    pos += 4;
    return v;
  };
};

export function seededRng(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function shuffle(items, rng) {
  const a = [...items];
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

/** allowed(giver, recipient) -> boolean. Self-gifts are always excluded here. */
function buildOptions(ids, allowed, rng) {
  const options = new Map();
  for (const g of ids) {
    options.set(g, shuffle(ids.filter((r) => r !== g && allowed(g, r)), rng));
  }
  return options;
}

function tryAssign(giver, options, matchR, visited) {
  for (const r of options.get(giver)) {
    if (visited.has(r)) continue;
    visited.add(r);
    const current = matchR.get(r);
    if (current === undefined || tryAssign(current, options, matchR, visited)) {
      matchR.set(r, giver);
      return true;
    }
  }
  return false;
}

const toAssignment = (matchR) => new Map([...matchR].map(([r, g]) => [g, r]));

export function hasSwaps(assignment) {
  for (const [g, r] of assignment) if (assignment.get(r) === g) return true;
  return false;
}

/**
 * Make a full draw.
 * Returns { ok: true, assignment: Map(giver -> recipient), hasSwaps }
 *      or { ok: false, reason, stuck: [ids] } where `stuck` is a group of people whose combined
 *         allowed recipients are too few (a Hall violation), so the organizer knows which rules to relax.
 */
export function drawAssignments(ids, allowed, { rng = secureRng(), avoidSwaps = true, attempts = 200 } = {}) {
  if (ids.length < 3) return { ok: false, reason: 'TOO_FEW', stuck: [] };
  let fallback = null;
  for (let attempt = 0; attempt < attempts; attempt++) {
    const options = buildOptions(ids, allowed, rng);
    const matchR = new Map();
    for (const g of shuffle(ids, rng)) {
      const visited = new Set();
      if (!tryAssign(g, options, matchR, visited)) {
        // Maximum matching is independent of order, so the first failure is final.
        const stuck = [g, ...[...visited].map((r) => matchR.get(r))];
        return { ok: false, reason: 'NO_VALID_DRAW', stuck: [...new Set(stuck)] };
      }
    }
    const assignment = toAssignment(matchR);
    const swaps = hasSwaps(assignment);
    if (!swaps || !avoidSwaps) return { ok: true, assignment, hasSwaps: swaps };
    fallback = { ok: true, assignment, hasSwaps: true };
  }
  return fallback; // swaps are unavoidable with these rules
}

/**
 * Remove `leaverId` from an existing draw with the fewest changes.
 * Two people are left unmatched: the giver who had the leaver, and the person the leaver was
 * buying for. We try the direct pairing first, then search for one augmenting path.
 * Returns { ok, assignment, changed: [giver ids whose recipient changed] } or { ok: false, reason }.
 */
export function repairAfterLeave(assignment, leaverId, allowed, { rng = secureRng() } = {}) {
  const members = [...assignment.keys()].filter((id) => id !== leaverId);
  if (members.length < 3) return { ok: false, reason: 'TOO_FEW' };
  const orphanedRecipient = assignment.get(leaverId);
  let orphanedGiver;
  const matchR = new Map();
  for (const [g, r] of assignment) {
    if (g === leaverId) continue;
    if (r === leaverId) orphanedGiver = g;
    else matchR.set(r, g);
  }
  const options = buildOptions(members, allowed, rng);
  const first = options.get(orphanedGiver);
  const at = first.indexOf(orphanedRecipient);
  if (at > 0) {
    first.splice(at, 1);
    first.unshift(orphanedRecipient);
  }
  if (!tryAssign(orphanedGiver, options, matchR, new Set())) return { ok: false, reason: 'NO_REPAIR' };
  const next = toAssignment(matchR);
  const changed = members.filter((g) => next.get(g) !== assignment.get(g));
  return { ok: true, assignment: next, changed };
}

/** Check a draw against the rules. Used by tests and as a safety net before saving. */
export function validateAssignment(ids, assignment, allowed) {
  const recipients = new Set();
  for (const g of ids) {
    const r = assignment.get(g);
    if (!r || r === g || !ids.includes(r) || !allowed(g, r) || recipients.has(r)) return false;
    recipients.add(r);
  }
  return recipients.size === ids.length && assignment.size === ids.length;
}
