// Shared by the page and worker. Keep recency/byte accounting outside the user's asset caches.
(function (root) {
  "use strict";
  const limits = { listening: { count: 24, bytes: 256 * 1024 ** 2 }, content: { count: 320, bytes: 96 * 1024 ** 2 } };
  const queues = new Map();

  function serial(name, work) {
    if (root.navigator?.locks?.request) return root.navigator.locks.request(name, work);
    const job = (queues.get(name) || Promise.resolve()).then(work);
    queues.set(name, job.catch(() => {}));
    return job;
  }

  async function open(kind, scope, budget = limits[kind], storage = root.caches) {
    const name = "verba-folio-" + kind + ":" + scope;
    const cache = await storage.open(name);
    const ledger = await storage.open("verba-folio-lru:" + scope);
    const index = new URL("./.cache-" + kind, scope).href;
    const url = key => new URL(key.url || key, scope).href;
    const save = rows => ledger.put(index, new Response(JSON.stringify([...rows])));
    async function load() {
      const file = await ledger.match(index);
      if (file) {
        try { return new Map(await file.json()); } catch { /* Rebuild a damaged index. */ }
      }
      const rows = new Map();
      // One-time migration for assets cached before this version; never trust compressed wire sizes.
      for (const key of await cache.keys()) {
        const response = await cache.match(key);
        if (response) rows.set(url(key), (await response.blob()).size);
      }
      return rows;
    }
    async function trim(rows) {
      let total = [...rows.values()].reduce((a, b) => a + b, 0);
      for (const [key, bytes] of rows) {
        if (rows.size <= budget.count && total <= budget.bytes) break;
        await cache.delete(key);
        rows.delete(key);
        total -= bytes;
      }
      await save(rows);
    }
    return {
      keys: () => cache.keys(),
      match(key, touch = true) {
        return serial(name, async () => {
          const entry = await cache.match(key);
          if (entry && touch) {
            const rows = await load(), id = url(key);
            const bytes = rows.get(id) ?? (await entry.clone().blob()).size;
            rows.delete(id);
            rows.set(id, bytes);
            await trim(rows);
          }
          return entry;
        });
      },
      put(key, response) {
        return serial(name, async () => {
          if (response.status !== 200 || key.headers?.has("Range")) return false;
          const size = (await response.clone().blob()).size;
          if (size > budget.bytes) throw new DOMException("超出单项离线容量", "QuotaExceededError");
          const id = url(key), rows = await load();
          await cache.put(key, response);
          rows.delete(id);
          rows.set(id, size);
          try { await trim(rows); }
          catch (error) { await ledger.delete(index); throw error; }
          return true;
        });
      },
      delete(key) {
        return serial(name, async () => {
          const rows = await load();
          const result = await cache.delete(key);
          rows.delete(url(key));
          await save(rows);
          return result;
        });
      },
      prune: () => serial(name, async () => trim(await load())),
    };
  }
  root.VerbaCache = { open, limits };
})(typeof self === "undefined" ? globalThis : self);
