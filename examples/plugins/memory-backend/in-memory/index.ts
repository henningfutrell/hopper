// A memory backend: where the repository memory entries are kept. The hopper still decides what a job learns and is
// offered; the backend only keeps the entries. This one keeps them in the daemon's memory, so they are gone at a restart,
// at most `limit` of them (the oldest change goes first). Its calls are synchronous, as the role asks.
//   memoryBackend: { name: scratch, plugin: in-memory, options: { limit: 500 } }
import type { MemoryBackend, PluginDefinition } from 'hopper/plugin';

type Entry = ReturnType<MemoryBackend['list']>[number];

export default {
  id: 'in-memory',
  role: 'memory-backend',
  describe: 'Keeps the memory entries in the daemon\'s memory, until a restart',
  version: '1.0.0', // the plugin's own version, shown in the UI
  contract: 1, // the plugin contract it is written for (design.md "One plugin model")
  options: (z) => z.object({ limit: z.number().int().positive().default(1000) }),
  async detect() { return { status: 'available' }; },
  create(_ctx, options) {
    const entries = new Map<string, Entry>();
    const newestFirst = (a: Entry, b: Entry) => b.updatedAt.localeCompare(a.updatedAt);
    return {
      // A memory store's key: a repository's `owner/name`, else the entry's `store` (`org:<owner>`, `global`, ...).
      list: (store?: string) => [...entries.values()].filter((e) => store === undefined || (e.store ?? e.repo) === store).sort(newestFirst),
      get: (id: string) => entries.get(id),
      put(e: Entry) {
        entries.set(e.id, e);
        if (entries.size <= options.limit) return;
        const oldest = [...entries.values()].sort(newestFirst).at(-1)!;
        entries.delete(oldest.id);
      },
      remove: (id: string) => entries.delete(id),
    };
  },
} satisfies PluginDefinition<'memory-backend'>;
