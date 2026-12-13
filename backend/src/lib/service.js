// Business logic. Knows nothing about HTTP or DynamoDB: it talks to a repo with a small contract.
//
// Key layout (single table):
//   GROUP#<g>  META                  group settings and status (open | drawing | drawn | repairing)
//   GROUP#<g>  MEMBER#<userId>       display name and wishlist
//   GROUP#<g>  RULE#<a>~<b>          off-limits pair (directed or both ways)
//   GROUP#<g>  ASSIGN#<giverId>      who this giver buys for (only ever read for the caller)
//   JOIN#<code> META                 join code -> group id
//   USER#<id>  GROUP#<g>             index of a user's groups
import { AppError, badRequest, forbidden, notFound, conflict, unprocessable } from './errors.js';
import { newId, newJoinCode } from './ids.js';
import { drawAssignments, repairAfterLeave, validateAssignment, secureRng } from './draw.js';

const MAX_MEMBERS = 500;
const gpk = (g) => `GROUP#${g}`;
const text = (v, field, { min = 0, max }) => {
  const s = typeof v === 'string' ? v.trim() : '';
  if (s.length < min || s.length > max) throw badRequest(`${field} must be ${min ? `${min} to ` : 'up to '}${max} characters.`);
  return s;
};

export function createService({ repo, rng = secureRng(), now = () => new Date().toISOString() }) {
  async function loadGroup(groupId) {
    const meta = await repo.get(gpk(groupId), 'META');
    if (!meta) throw notFound('Group not found.');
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
  const loadMembers = async (g) => (await repo.query(gpk(g), 'MEMBER#'));
  const loadRules = async (g) => (await repo.query(gpk(g), 'RULE#'));

  function allowedFrom(rules) {
    const blocked = new Set();
    for (const r of rules) {
      blocked.add(`${r.a}>${r.b}`);
      if (!r.directed) blocked.add(`${r.b}>${r.a}`);
    }
    return (g, r) => !blocked.has(`${g}>${r}`);
  }

  async function addToUserIndex(userId, meta) {
    await repo.put({ pk: `USER#${userId}`, sk: `GROUP#${meta.groupId}`, groupId: meta.groupId, groupName: meta.name, joinedAt: now() });
  }

  return {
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
      let joinCode;
      for (let i = 0; i < 8; i++) {
        const code = newJoinCode();
        if (await repo.putIfAbsent({ pk: `JOIN#${code}`, sk: 'META', groupId })) { joinCode = code; break; }
      }
      if (!joinCode) throw new AppError(500, 'JOIN_CODE', 'Could not allocate a join code. Try again.');
      const meta = { pk: gpk(groupId), sk: 'META', groupId, name, budget, currency, exchangeDate, organizerId: user.id, joinCode, status: 'open', drawVersion: 0, createdAt: now() };
      await repo.put(meta);
      await repo.put({ pk: gpk(groupId), sk: `MEMBER#${user.id}`, userId: user.id, displayName, wishlist: { items: [], note: '' }, joinedAt: now() });
      await addToUserIndex(user.id, meta);
      return { groupId, joinCode };
    },

    async joinGroup(user, input) {
      const code = text(input.joinCode, 'Join code', { min: 4, max: 12 }).toUpperCase();
      const displayName = text(input.displayName ?? user.name, 'Your name', { min: 1, max: 40 });
      const link = await repo.get(`JOIN#${code}`, 'META');
      if (!link) throw notFound('No group has that join code.');
      const meta = await loadGroup(link.groupId);
      const existing = await repo.get(gpk(meta.groupId), `MEMBER#${user.id}`);
      if (existing) return { groupId: meta.groupId };
      if (meta.status !== 'open') throw conflict('DRAW_ALREADY_RUN', 'The draw has already been run, so new people cannot join. Ask the organizer to reset it.');
      if ((await loadMembers(meta.groupId)).length >= MAX_MEMBERS) throw conflict('GROUP_FULL', `Groups are limited to ${MAX_MEMBERS} people.`);
      await repo.put({ pk: gpk(meta.groupId), sk: `MEMBER#${user.id}`, userId: user.id, displayName, wishlist: { items: [], note: '' }, joinedAt: now() });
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
      await repo.put({ pk: gpk(groupId), sk: `RULE#${a}~${b}`, a, b, directed });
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
      const previous = meta.status;
      if (!(await repo.transition(gpk(groupId), 'META', force ? ['open', 'drawn'] : ['open'], 'drawing'))) {
        throw conflict('BUSY', 'The group is changing right now. Try again in a moment.');
      }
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
        const version = meta.drawVersion + 1;
        await repo.putMany([...res.assignment].map(([giverId, recipientId]) => ({
          pk: gpk(groupId), sk: `ASSIGN#${giverId}`, giverId, recipientId, version, notice: null,
        })));
        await repo.transition(gpk(groupId), 'META', ['drawing'], 'drawn', { drawVersion: version, drawnAt: now(), resetReason: null });
        return { status: 'drawn', participants: ids.length };
      } catch (e) {
        await repo.transition(gpk(groupId), 'META', ['drawing'], previous);
        throw e;
      }
    },

    /** The only way to read an assignment: your own, and your recipient's wishlist. */
    async getMyDraw(user, groupId) {
      const { meta } = await requireMember(groupId, user.id);
      if (meta.status !== 'drawn' && meta.status !== 'repairing') throw notFound('The draw has not been run yet.');
      const a = await repo.get(gpk(groupId), `ASSIGN#${user.id}`);
      if (!a) throw notFound('You have no assignment yet.');
      const recipient = await repo.get(gpk(groupId), `MEMBER#${a.recipientId}`);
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
      if (!(await repo.transition(gpk(groupId), 'META', ['drawn'], 'repairing'))) {
        throw conflict('BUSY', 'The group is changing right now. Try again in a moment.');
      }
      try {
        const assigns = await repo.query(gpk(groupId), 'ASSIGN#');
        const assignment = new Map(assigns.map((a) => [a.giverId, a.recipientId]));
        const allowed = allowedFrom(await loadRules(groupId));
        const res = repairAfterLeave(assignment, memberId, allowed, { rng });
        if (res.ok) {
          const stamp = now();
          const changedRows = res.changed.map((g) => ({
            pk: gpk(groupId), sk: `ASSIGN#${g}`, giverId: g, recipientId: res.assignment.get(g), version: meta.drawVersion,
            notice: 'Someone left the exchange, so your recipient changed. The person shown now is your match.', noticeAt: stamp,
          }));
          await repo.putMany(changedRows);
          await repo.delete(gpk(groupId), `ASSIGN#${memberId}`);
          await cleanup();
          await repo.transition(gpk(groupId), 'META', ['repairing'], 'drawn');
          return { status: 'drawn', reassigned: res.changed.length };
        }
        // No repair exists (or too few people left): clear the draw so the organizer can run it again.
        await repo.deleteMany(assigns.map((a) => ({ pk: a.pk, sk: a.sk })));
        await cleanup();
        await repo.transition(gpk(groupId), 'META', ['repairing'], 'open', {
          resetReason: res.reason === 'TOO_FEW' ? 'Someone left and fewer than 3 people remain.' : 'Someone left and the rules leave no way to patch the draw, so it was reset.',
        });
        return { status: 'open', reassigned: 0, reset: true };
      } catch (e) {
        await repo.transition(gpk(groupId), 'META', ['repairing'], 'drawn');
        throw e;
      }
    },
  };
}
