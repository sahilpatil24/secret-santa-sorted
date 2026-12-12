// In-memory repository with the same contract as the DynamoDB one. Used by tests and the local dev server.
const k = (pk, sk) => `${pk}\u0000${sk}`;

export function createMemoryRepo() {
  const store = new Map();
  return {
    async get(pk, sk) {
      const v = store.get(k(pk, sk));
      return v ? structuredClone(v) : null;
    },
    async put(item) {
      store.set(k(item.pk, item.sk), structuredClone(item));
    },
    async putIfAbsent(item) {
      if (store.has(k(item.pk, item.sk))) return false;
      store.set(k(item.pk, item.sk), structuredClone(item));
      return true;
    },
    async putMany(items) {
      for (const i of items) store.set(k(i.pk, i.sk), structuredClone(i));
    },
    async delete(pk, sk) {
      store.delete(k(pk, sk));
    },
    async deleteMany(keys) {
      for (const { pk, sk } of keys) store.delete(k(pk, sk));
    },
    async query(pk, skPrefix = '') {
      return [...store.values()]
        .filter((i) => i.pk === pk && i.sk.startsWith(skPrefix))
        .sort((a, b) => (a.sk < b.sk ? -1 : 1))
        .map((i) => structuredClone(i));
    },
    /** Move status from one of `fromStatuses` to `to` atomically. Returns false if the condition failed. */
    async transition(pk, sk, fromStatuses, to, patch = {}) {
      const cur = store.get(k(pk, sk));
      if (!cur || !fromStatuses.includes(cur.status)) return false;
      store.set(k(pk, sk), { ...cur, ...patch, status: to });
      return true;
    },
    _dump: () => [...store.values()],
  };
}
