// Pure draw logic. No I/O, so it is easy to test.
//
// A draw is a perfect matching in a bipartite graph: every person appears once as a giver
// and once as a recipient, and an edge giver -> recipient exists when that gift is allowed.
// Kuhn's augmenting-path algorithm finds a maximum matching; a perfect one means a valid draw.
import { randomBytes } from 'node:crypto';

export const secureRng = () => () => randomBytes(4).readUInt32LE(0) / 2 ** 32;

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
