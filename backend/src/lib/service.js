// Business logic. Knows nothing about HTTP, DynamoDB or KMS: it talks to a repo, a crypto and an identity adapter.
//
// Key layout (single table):
//   GROUP#<g>  META                       settings, status, activeVersion, wrapped data key, lock fields
//   GROUP#<g>  MEMBER#<userId>            display name and wishlist
//   GROUP#<g>  RULE#<a>~<b>               off-limits pair (directed or both ways)
//   GROUP#<g>  ASSIGN#<version>#<giver>   encrypted recipient. One immutable set per draw version.
//   JOIN#<code> META                      join code -> group id
//   USER#<id>  GROUP#<g>                  index of a user's groups
//   THROTTLE#<id> JOIN#<window>           wrong-join-code counter
// Every item that belongs to a group carries the group's `ttl` (epoch seconds) so DynamoDB removes it after the
// retention period.
//
// A draw is never edited in place. A draw or repair writes a complete new version, then flips META.activeVersion
// in one conditional write. Readers see either the old draw or the new one, never a mix, and a crash halfway
// leaves the old draw intact.
import { AppError, badRequest, forbidden, notFound, conflict, unprocessable } from './errors.js';
import { newId, newJoinCode } from './ids.js';
import { drawAssignments, repairAfterLeave, validateAssignment, secureRng } from './draw.js';
import { createLocalCrypto } from './crypto.js';
import { createLocalIdentity } from './identity.js';

const MAX_MEMBERS = 500;
const LOCK_MS = 60_000;              // a draw or repair that has held the lock longer than this is treated as crashed
const JOIN_WINDOW_S = 15 * 60;
const JOIN_MAX_WRONG = 10;           // wrong join codes per user per window
const DAY_MS = 86_400_000;
const gpk = (g) => `GROUP#${g}`;
const assignKey = (v, giver) => `ASSIGN#${v}#${giver}`;
const assignPrefix = (v) => `ASSIGN#${v}#`;

const text = (v, field, { min = 0, max }) => {
  const s = typeof v === 'string' ? v.trim() : '';
  if (s.length < min || s.length > max) throw badRequest(`${field} must be ${min ? `${min} to ` : 'up to '}${max} characters.`);
  return s;
};

/** Retention: 30 days after the exchange date, or 120 days after creation when there is no date. Never less than 30 days. */
export function retentionTtl(createdMs, exchangeDate) {
  const base = exchangeDate ? Date.parse(`${exchangeDate}T00:00:00Z`) + 30 * DAY_MS : createdMs + 120 * DAY_MS;
  return Math.floor(Math.max(base, createdMs + 30 * DAY_MS) / 1000);
}

export function createService({ repo, crypto = createLocalCrypto(), identity = createLocalIdentity(), rng = secureRng(), now = () => new Date().toISOString() }) {
  const nowMs = () => Date.parse(now());
  const own = (meta, item) => ({ ...item, ttl: meta.ttl });

  /** Load a group. A crashed draw or repair (lock older than LOCK_MS) is rolled back first. */
  async function loadGroup(groupId, { allowDeleting = false } = {}) {
    let meta = await repo.get(gpk(groupId), 'META');
    if (!meta || (meta.status === 'deleting' && !allowDeleting)) throw notFound('Group not found.');
    const locked = meta.status === 'drawing' || meta.status === 'repairing';
    if (locked && meta.lockedAt && nowMs() - Date.parse(meta.lockedAt) > LOCK_MS) {
      await repo.transition(gpk(groupId), 'META', [meta.status], meta.prevStatus ?? 'open', { lockedAt: null, prevStatus: null }, { lockedAt: meta.lockedAt });
      meta = await repo.get(gpk(groupId), 'META');
    }
    return meta;
  }
  async function requireMember(groupId, userId) {
    const meta = await loadGroup(groupId);
    const member = await repo.get(gpk(groupId), `MEMBER#${userId}`);
    if (!member) throw forbidden('You are not in this group.');
    return { meta, member };
  }
  async function requireOrganizer(groupId, userId) {
    const ctx = await requireMember(groupId, userId);
    if (ctx.meta.organizerId !== userId) throw forbidden('Only the organizer can do this.');
    return ctx;
  }
  const loadMembers = (g) => repo.query(gpk(g), 'MEMBER#');
  const loadRules = (g) => repo.query(gpk(g), 'RULE#');

  function allowedFrom(rules) {
    const blocked = new Set();
    for (const r of rules) {
      blocked.add(`${r.a}>${r.b}`);
      if (!r.directed) blocked.add(`${r.b}>${r.a}`);
    }
    return (g, r) => !blocked.has(`${g}>${r}`);
  }

  async function addToUserIndex(userId, meta) {
    await repo.put(own(meta, { pk: `USER#${userId}`, sk: `GROUP#${meta.groupId}`, groupId: meta.groupId, groupName: meta.name, joinedAt: now() }));
  }

  /** Take the group's lock (compare-and-set on status) and reserve the next draw version. */
  async function lock(groupId, meta, from, to) {
    const stamp = now();
    const version = (meta.versionCounter ?? meta.activeVersion ?? 0) + 1;
    const ok = await repo.transition(gpk(groupId), 'META', from, to, { lockedAt: stamp, prevStatus: meta.status, versionCounter: version });
    if (!ok) throw conflict('BUSY', 'The group is changing right now. Try again in a moment.');
    return { stamp, version, prev: meta.status };
  }
  /** Give the lock back (only if it is still ours) and restore the previous status. */
  const release = (groupId, L, from) => repo.transition(gpk(groupId), 'META', [from], L.prev, { lockedAt: null, prevStatus: null }, { lockedAt: L.stamp });

  /** Delete every assignment set except `keep`. Best effort: leftovers expire with the group's ttl. */
  async function pruneVersions(groupId, keep) {
    try {
      const rows = await repo.query(gpk(groupId), 'ASSIGN#');
      await repo.deleteMany(rows.filter((r) => r.version !== keep).map((r) => ({ pk: r.pk, sk: r.sk })));
    } catch (e) { console.error('pruneVersions failed', e); }
  }

  const api = {
    async createGroup(user, input) {
      const name = text(input.name, 'Group name', { min: 1, max: 60 });
      const displayName = text(input.displayName ?? user.name, 'Your name', { min: 1, max: 40 });
      const budget = Number(input.budget);
      if (!Number.isFinite(budget) || budget <= 0 || budget > 1_000_000) throw badRequest('Budget must be a positive number.');
      const currency = String(input.currency ?? 'INR').toUpperCase();
      if (!/^[A-Z]{3}$/.test(currency)) throw badRequest('Currency must be a 3-letter code such as INR or USD.');
      const exchangeDate = input.exchangeDate ? String(input.exchangeDate) : null;
      if (exchangeDate && !/^\d{4}-\d{2}-\d{2}$/.test(exchangeDate)) throw badRequest('Exchange date must look like 2026-12-25.');

      const groupId = newId();
      const ttl = retentionTtl(nowMs(), exchangeDate);
      let joinCode;
      for (let i = 0; i < 8; i++) {
        const code = newJoinCode();
        if (await repo.putIfAbsent({ pk: `JOIN#${code}`, sk: 'META', groupId, ttl })) { joinCode = code; break; }
      }
      if (!joinCode) throw new AppError(500, 'JOIN_CODE', 'Could not allocate a join code. Try again.');
      const meta = { pk: gpk(groupId), sk: 'META', groupId, name, budget, currency, exchangeDate, organizerId: user.id, joinCode, status: 'open', drawVersion: 0, activeVersion: null, createdAt: now(), ttl };
      await repo.put(meta);
      await repo.put(own(meta, { pk: gpk(groupId), sk: `MEMBER#${user.id}`, userId: user.id, displayName, wishlist: { items: [], note: '' }, joinedAt: now() }));
      await addToUserIndex(user.id, meta);
      return { groupId, joinCode };
    },

    async joinGroup(user, input) {
      const code = text(input.joinCode, 'Join code', { min: 4, max: 12 }).toUpperCase();
      const displayName = text(input.displayName ?? user.name, 'Your name', { min: 1, max: 40 });
      // Slow down anyone guessing codes: a limited number of wrong codes per user per window.
      const win = Math.floor(nowMs() / 1000 / JOIN_WINDOW_S);
      const throttleKey = { pk: `THROTTLE#${user.id}`, sk: `JOIN#${win}` };
      const used = await repo.get(throttleKey.pk, throttleKey.sk);
      if (used && used.count >= JOIN_MAX_WRONG) throw new AppError(429, 'TOO_MANY_ATTEMPTS', 'Too many wrong codes. Wait a few minutes and try again.');
      const link = await repo.get(`JOIN#${code}`, 'META');
      if (!link) {
        await repo.increment(throttleKey.pk, throttleKey.sk, 'count', (win + 1) * JOIN_WINDOW_S + 300);
        throw notFound('No group has that join code.');
      }
      const meta = await loadGroup(link.groupId);
      const existing = await repo.get(gpk(meta.groupId), `MEMBER#${user.id}`);
      if (existing) return { groupId: meta.groupId };
      if (meta.status !== 'open') throw conflict('DRAW_ALREADY_RUN', 'The draw has already been run, so new people cannot join. Ask the organizer to reset it.');
      if ((await loadMembers(meta.groupId)).length >= MAX_MEMBERS) throw conflict('GROUP_FULL', `Groups are limited to ${MAX_MEMBERS} people.`);
      await repo.put(own(meta, { pk: gpk(meta.groupId), sk: `MEMBER#${user.id}`, userId: user.id, displayName, wishlist: { items: [], note: '' }, joinedAt: now() }));
      await addToUserIndex(user.id, meta);
      return { groupId: meta.groupId };
    },

    async listMyGroups(user) {
      const rows = await repo.query(`USER#${user.id}`, 'GROUP#');
      return rows.map((r) => ({ groupId: r.groupId, name: r.groupName }));
    },

    async getGroup(user, groupId) {
      const { meta, member } = await requireMember(groupId, user.id);
      const members = await loadMembers(groupId);
      const isOrganizer = meta.organizerId === user.id;
      const nameOf = new Map(members.map((m) => [m.userId, m.displayName]));
      const out = {
        groupId, name: meta.name, budget: meta.budget, currency: meta.currency, exchangeDate: meta.exchangeDate,
        status: meta.status, drawVersion: meta.drawVersion, resetReason: meta.resetReason ?? null,
        expiresAt: meta.ttl ? new Date(meta.ttl * 1000).toISOString() : null,
        joinCode: meta.joinCode, isOrganizer, me: { id: user.id, displayName: member.displayName, wishlist: member.wishlist },
        members: members.map((m) => ({ id: m.userId, displayName: m.displayName, isOrganizer: m.userId === meta.organizerId, hasWishlist: m.wishlist.items.length > 0 })),
      };
      if (isOrganizer) {
        out.rules = (await loadRules(groupId)).map((r) => ({ id: `${r.a}~${r.b}`, a: r.a, b: r.b, aName: nameOf.get(r.a), bName: nameOf.get(r.b), directed: r.directed }));
      }
      return out;
    },

    async setWishlist(user, groupId, input) {
      const { member } = await requireMember(groupId, user.id);
      if (!Array.isArray(input.items) || input.items.length > 20) throw badRequest('A wishlist can have up to 20 items.');
      const items = input.items.map((i) => text(i, 'Wishlist item', { min: 1, max: 120 }));
      const note = text(input.note ?? '', 'Note', { max: 300 });
      await repo.put({ ...member, wishlist: { items, note } });
      return { ok: true };
    },

    async addRule(user, groupId, input) {
      const { meta } = await requireOrganizer(groupId, user.id);
      if (meta.status !== 'open') throw conflict('DRAW_ALREADY_RUN', 'Rules can only change before the draw. Reset the draw first.');
      let { a, b } = input;
      const directed = Boolean(input.directed);
      if (!a || !b || a === b) throw badRequest('Pick two different people.');
      const [ma, mb] = await Promise.all([repo.get(gpk(groupId), `MEMBER#${a}`), repo.get(gpk(groupId), `MEMBER#${b}`)]);
      if (!ma || !mb) throw badRequest('Both people must be in the group.');
      if (!directed && a > b) [a, b] = [b, a];
      await repo.put(own(meta, { pk: gpk(groupId), sk: `RULE#${a}~${b}`, a, b, directed }));
      return { id: `${a}~${b}` };
    },

    async removeRule(user, groupId, ruleId) {
      const { meta } = await requireOrganizer(groupId, user.id);
      if (meta.status !== 'open') throw conflict('DRAW_ALREADY_RUN', 'Rules can only change before the draw. Reset the draw first.');
      await repo.delete(gpk(groupId), `RULE#${ruleId}`);
      return { ok: true };
    },

    /** Run (or with force, re-run) the draw. Never returns the assignments. */
    async runDraw(user, groupId, { force = false } = {}) {
      const { meta } = await requireOrganizer(groupId, user.id);
      if (meta.status === 'drawn' && !force) throw conflict('DRAW_ALREADY_RUN', 'The draw has already been run. Use redraw to start over.');
      const L = await lock(groupId, meta, force ? ['open', 'drawn'] : ['open'], 'drawing');
      try {
        const members = await loadMembers(groupId);
        const ids = members.map((m) => m.userId);
        const allowed = allowedFrom(await loadRules(groupId));
        const res = drawAssignments(ids, allowed, { rng });
        if (!res.ok) {
          const names = new Map(members.map((m) => [m.userId, m.displayName]));
          if (res.reason === 'TOO_FEW') throw unprocessable('TOO_FEW', 'You need at least 3 people to draw.');
          const who = res.stuck.map((id) => names.get(id)).join(', ');
          throw unprocessable('NO_VALID_DRAW', `No valid draw exists with the current rules. The problem involves: ${who}. Remove one of the rules that involve them.`, { stuck: res.stuck });
        }
        if (!validateAssignment(ids, res.assignment, allowed)) throw new AppError(500, 'INTERNAL', 'Draw failed its own safety check.');

        const wrapped = meta.dataKeyWrapped ?? (await crypto.newGroupKey(groupId)).wrapped;
        const sealer = await crypto.sealer(groupId, wrapped);
        await repo.putMany([...res.assignment].map(([giverId, recipientId]) => own(meta, {
          pk: gpk(groupId), sk: assignKey(L.version, giverId), giverId, recipientEnc: sealer.seal(giverId, recipientId), version: L.version, notice: null,
        })));
        const flipped = await repo.transition(gpk(groupId), 'META', ['drawing'], 'drawn', {
          activeVersion: L.version, drawVersion: L.version, drawnAt: now(), resetReason: null, dataKeyWrapped: wrapped, lockedAt: null, prevStatus: null,
        }, { lockedAt: L.stamp });
        if (!flipped) throw conflict('BUSY', 'Another change took over while drawing. Nothing was changed; try again.');
        await pruneVersions(groupId, L.version);
        return { status: 'drawn', participants: ids.length };
      } catch (e) {
        await release(groupId, L, 'drawing');
        throw e;
      }
    },

    /** The only way to read an assignment: your own, and your recipient's wishlist. */
    async getMyDraw(user, groupId) {
      const { meta } = await requireMember(groupId, user.id);
      if (!meta.activeVersion) throw notFound('The draw has not been run yet.');
      const a = await repo.get(gpk(groupId), assignKey(meta.activeVersion, user.id));
      if (!a) throw notFound('You have no assignment yet.');
      const sealer = await crypto.sealer(groupId, meta.dataKeyWrapped);
      const recipient = await repo.get(gpk(groupId), `MEMBER#${sealer.unseal(user.id, a.recipientEnc)}`);
      if (!recipient) throw notFound('Your match is no longer in the group. Ask the organizer.');
      return {
        recipient: { displayName: recipient.displayName, wishlist: recipient.wishlist },
        budget: meta.budget, currency: meta.currency, exchangeDate: meta.exchangeDate,
        version: a.version, notice: a.notice ?? null,
      };
    },

    /** A person leaves, or the organizer removes someone. Before the draw this is a plain delete. */
    async removeMember(user, groupId, memberId) {
      const { meta } = await requireMember(groupId, user.id);
      if (memberId !== user.id && meta.organizerId !== user.id) throw forbidden('Only the organizer can remove other people.');
      if (memberId === meta.organizerId) throw conflict('ORGANIZER_CANNOT_LEAVE', 'The organizer cannot leave the group.');
      const target = await repo.get(gpk(groupId), `MEMBER#${memberId}`);
      if (!target) throw notFound('That person is not in the group.');

      const cleanup = async () => {
        const rules = (await loadRules(groupId)).filter((r) => r.a === memberId || r.b === memberId);
        await repo.deleteMany([
          { pk: gpk(groupId), sk: `MEMBER#${memberId}` },
          { pk: `USER#${memberId}`, sk: `GROUP#${groupId}` },
          ...rules.map((r) => ({ pk: r.pk, sk: r.sk })),
        ]);
      };

      if (meta.status === 'open') {
        await cleanup();
        return { status: 'open', reassigned: 0 };
      }
      const L = await lock(groupId, meta, ['drawn'], 'repairing');
      try {
        const rows = await repo.query(gpk(groupId), assignPrefix(meta.activeVersion));
        const sealer = await crypto.sealer(groupId, meta.dataKeyWrapped);
        const assignment = new Map(rows.map((r) => [r.giverId, sealer.unseal(r.giverId, r.recipientEnc)]));
        const earlier = new Map(rows.map((r) => [r.giverId, { notice: r.notice ?? null, noticeAt: r.noticeAt }]));

        if (!assignment.has(memberId)) { // an earlier attempt already patched the draw and stopped before cleanup
          await cleanup();
          await release(groupId, L, 'repairing');
          return { status: 'drawn', reassigned: 0 };
        }
        const res = repairAfterLeave(assignment, memberId, allowedFrom(await loadRules(groupId)), { rng });
        if (res.ok) {
          const stamp = now();
          const changed = new Set(res.changed);
          await repo.putMany([...res.assignment].map(([giverId, recipientId]) => own(meta, {
            pk: gpk(groupId), sk: assignKey(L.version, giverId), giverId, recipientEnc: sealer.seal(giverId, recipientId), version: L.version,
            ...(changed.has(giverId)
              ? { notice: 'Someone left the exchange, so your recipient changed. The person shown now is your match.', noticeAt: stamp }
              : earlier.get(giverId)),
          })));
          const flipped = await repo.transition(gpk(groupId), 'META', ['repairing'], 'drawn', {
            activeVersion: L.version, drawVersion: L.version, lockedAt: null, prevStatus: null,
          }, { lockedAt: L.stamp });
          if (!flipped) throw conflict('BUSY', 'Another change took over. Nothing was changed; try again.');
          await cleanup();
          await pruneVersions(groupId, L.version);
          return { status: 'drawn', reassigned: res.changed.length };
        }
        // No repair exists (or too few people left): reset so the organizer can run the draw again.
        const flipped = await repo.transition(gpk(groupId), 'META', ['repairing'], 'open', {
          activeVersion: null, lockedAt: null, prevStatus: null,
          resetReason: res.reason === 'TOO_FEW' ? 'Someone left and fewer than 3 people remain.' : 'Someone left and the rules leave no way to patch the draw, so it was reset.',
        }, { lockedAt: L.stamp });
        if (!flipped) throw conflict('BUSY', 'Another change took over. Nothing was changed; try again.');
        await cleanup();
        await pruneVersions(groupId, null);
        return { status: 'open', reassigned: 0, reset: true };
      } catch (e) {
        await release(groupId, L, 'repairing');
        throw e;
      }
    },

    /** Organizer deletes the whole exchange for everyone. Safe to retry if it stops halfway. */
    async deleteGroup(user, groupId) {
      const meta = await loadGroup(groupId, { allowDeleting: true });
      if (meta.organizerId !== user.id) throw forbidden('Only the organizer can delete the exchange.');
      if (meta.status !== 'deleting' && !(await repo.transition(gpk(groupId), 'META', ['open', 'drawn'], 'deleting', { lockedAt: now() }))) {
        throw conflict('BUSY', 'The group is changing right now. Try again in a moment.');
      }
      const items = await repo.query(gpk(groupId), '');
      const memberIds = items.filter((i) => i.sk.startsWith('MEMBER#')).map((i) => i.userId);
      await repo.deleteMany([
        ...items.filter((i) => i.sk !== 'META').map((i) => ({ pk: i.pk, sk: i.sk })),
        ...memberIds.map((id) => ({ pk: `USER#${id}`, sk: `GROUP#${groupId}` })),
        { pk: `JOIN#${meta.joinCode}`, sk: 'META' },
        { pk: gpk(groupId), sk: 'META' }, // last, so a retry can still find the group
      ]);
      return { deleted: true };
    },

    /**
     * Delete the caller's account: leave every exchange (the draw is patched), delete exchanges they organize,
     * remove their index rows and delete the sign-in account. If any exchange cannot be handled the account itself is
     * kept and the caller can retry (exchanges already handled stay handled).
     */
    async deleteAccount(user) {
      const rows = await repo.query(`USER#${user.id}`, 'GROUP#');
      const failed = [];
      for (const r of rows) {
        try {
          const meta = await repo.get(gpk(r.groupId), 'META');
          if (!meta) continue;
          if (meta.organizerId === user.id) await api.deleteGroup(user, r.groupId);
          else await api.removeMember(user, r.groupId, user.id);
        } catch (e) {
          if (e.status !== 404) failed.push(r.groupName ?? r.groupId);
        }
      }
      if (failed.length) throw conflict('PARTIAL_DELETE', `We could not finish removing you from: ${failed.join(', ')}. Your account is still active. Try again in a minute.`);
      await repo.deleteMany(rows.map((r) => ({ pk: r.pk, sk: r.sk })));
      await identity.deleteUser(user.username ?? user.id);
      return { deleted: true };
    },
  };
  return api;
}
