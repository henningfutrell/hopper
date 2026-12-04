// http: the memory entries kept in a remote store over HTTP (issue #3174 part 7, design.md "A memory backend kept outside
// the hopper"), with the memory backend key — the user's system secret `memory-backend-key`, set on Repository memory and
// opened at each call to the store, never in the plugins config. The port's calls are synchronous, so it answers from its
// own copy: read from the store in create and again at each sync; a change goes into the copy at once and is sent to the
// store in order, and sent again at each sync until the store takes it. Until the store has been read every call throws,
// and the database answers it (src/plugins/memory-backend-slot.ts). The protocol is the hopper's own:
// `GET <url>/entries` answers `{ entries: MemoryEntry[] }`; `PUT <url>/entries/<id>` keeps one; `DELETE <url>/entries/<id>`
// removes one (a 404 is taken as removed). Each call sends `Authorization: Bearer <key>`.
import { memoryStoreOf } from '../../../domain/memory-stores.ts';
import type { MemoryBackend, MemoryEntry } from '../../../domain/repo-memory.ts';
import { maskSecret } from '../../../secrets/mask.ts';
import type { PluginDefinition } from '../../sdk.ts';

export interface HttpMemoryOptions { url: string; intervalSeconds: number }

/** The http backend: the port, and a sync now (tests, and a key just set). */
export type RemoteMemoryBackend = MemoryBackend & { sync(): Promise<void> };

/** Each call to the store is stopped after this long. */
const TIMEOUT_MS = 15_000;
export const NO_KEY = 'no memory backend key: an admin sets it on Repository memory (or `hopper memory backend-key set`)';

const message = (e: unknown): string => (e instanceof Error ? e.message : String(e));
const isEntry = (e: unknown): e is MemoryEntry => {
  const x = e as Partial<MemoryEntry> | null;
  return typeof x === 'object' && x !== null && typeof x.id === 'string' && typeof x.text === 'string' && typeof x.kind === 'string'
    && typeof x.state === 'string' && typeof x.updatedAt === 'string' && (typeof x.repo === 'string' || typeof x.store === 'string');
};

/** One call to the store; throws a reason with the key masked. */
async function call(url: string, key: string, method: string, path: string, body?: MemoryEntry): Promise<unknown> {
  let r: Response;
  try {
    r = await fetch(`${url}${path}`, {
      method, signal: AbortSignal.timeout(TIMEOUT_MS),
      headers: { authorization: `Bearer ${key}`, 'user-agent': 'hopper', ...(body ? { 'content-type': 'application/json' } : {}) },
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
  } catch (e) {
    throw new Error(maskSecret(`the memory store ${method} ${path}: ${message(e)}`, key, 'memory backend key'), { cause: e });
  }
  const text = await r.text();
  if (method === 'DELETE' && r.status === 404) return undefined;
  if (!r.ok) throw new Error(maskSecret(`the memory store ${method} ${path}: HTTP ${r.status}${r.status === 401 || r.status === 403 ? ': it refused the memory backend key' : ''}`, key, 'memory backend key'));
  if (method !== 'GET') return undefined;
  try { return JSON.parse(text) as unknown; } catch { throw new Error(`the memory store ${method} ${path}: the answer is not JSON`); }
}

/**
 * The one check of a key before it is kept: the store lists its entries with it. Why not never holds the key.
 */
export async function checkMemoryKey(url: string, key: string): Promise<{ ok: true } | { ok: false; why: string }> {
  try {
    await call(url.replace(/\/+$/, ''), key, 'GET', '/entries');
    return { ok: true };
  } catch (e) {
    return { ok: false, why: message(e) };
  }
}

export function createRemoteMemory(o: { url: string; intervalMs: number; key: () => string | undefined; logger: { warn(m: string): void } }): RemoteMemoryBackend {
  const url = o.url.replace(/\/+$/, '');
  const copy = new Map<string, MemoryEntry>();
  /** The changes the store has not taken yet, in order, one per entry: the newest. */
  const pending = new Map<string, MemoryEntry | 'removed'>();
  let loaded = false;
  let problem = 'the memory store has not been read yet';
  /** The sync running now, and the one asked for that has not started: a change made meanwhile joins it. */
  let running: Promise<void> | undefined;
  let queued: Promise<void> | undefined;

  const ready = (): void => {
    if (loaded) return;
    // A key set since the last sync is read at once, not an interval later.
    if (!running && o.key()) void sync();
    throw new Error(problem);
  };
  const change = (id: string, to: MemoryEntry | 'removed'): void => {
    pending.delete(id);
    pending.set(id, to);
    void sync();
  };

  async function once(): Promise<void> {
    let key: string | undefined;
    try {
      key = o.key();
      if (!key) problem = NO_KEY;
    } catch (e) {
      problem = `the memory backend key cannot be opened: ${message(e)}`;
    }
    if (!key) return;
    try {
      for (const [id, to] of [...pending]) {
        await call(url, key, to === 'removed' ? 'DELETE' : 'PUT', `/entries/${encodeURIComponent(id)}`, to === 'removed' ? undefined : to);
        if (pending.get(id) === to) pending.delete(id);
      }
      const answer = await call(url, key, 'GET', '/entries') as { entries?: unknown };
      if (!Array.isArray(answer?.entries)) throw new Error('the memory store GET /entries: the answer has no list of entries');
      const bad = answer.entries.find((e) => !isEntry(e));
      if (bad !== undefined) throw new Error('the memory store GET /entries: an item is not a memory entry');
      const remote = new Map((answer.entries as MemoryEntry[]).map((e) => [e.id, e]));
      // The store is the truth, but for a change it has not taken yet.
      for (const id of [...copy.keys()]) if (!remote.has(id) && !pending.has(id)) copy.delete(id);
      for (const [id, e] of remote) if (!pending.has(id)) copy.set(id, e);
      loaded = true;
    } catch (e) {
      problem = message(e);
      o.logger.warn(`hopper: memory backend http: ${problem}`);
    }
  }

  /** One sync at a time; one asked for while one runs runs after it. */
  function sync(): Promise<void> {
    if (queued) return queued;
    const mine: Promise<void> = (running ?? Promise.resolve()).then(() => { queued = undefined; return once(); })
      .finally(() => { if (running === mine) running = undefined; });
    queued = mine;
    running = mine;
    return mine;
  }

  const timer = setInterval(() => { void sync(); }, o.intervalMs);
  timer.unref();
  return {
    list(store) {
      ready();
      return [...copy.values()].filter((e) => store === undefined || memoryStoreOf(e) === store)
        .sort((a, b) => (a.updatedAt === b.updatedAt ? (a.id < b.id ? -1 : 1) : a.updatedAt < b.updatedAt ? 1 : -1)).map((e) => structuredClone(e));
    },
    get(id) {
      ready();
      const e = copy.get(id);
      return e && structuredClone(e);
    },
    put(e) {
      ready();
      copy.set(e.id, structuredClone(e));
      change(e.id, structuredClone(e));
    },
    remove(id) {
      ready();
      if (!copy.delete(id)) return false;
      change(id, 'removed');
      return true;
    },
    sync,
    close: () => { clearInterval(timer); },
  };
}

const httpMemory: PluginDefinition<'memory-backend', HttpMemoryOptions> = {
  id: 'http',
  role: 'memory-backend',
  describe: 'Keeps the memory entries in a remote store over HTTP, with the memory backend key set on Repository memory',
  options: (z) => z.object({
    url: z.url().meta({ commandBearing: true, description: 'the remote memory store: the hopper lists `<url>/entries` and keeps or removes `<url>/entries/<id>`, sending the memory backend key' }),
    intervalSeconds: z.number().int().min(5).max(3600).default(60).meta({ description: 'seconds between syncs with the remote store' }),
  }),
  // Never a call to the store here: whether the key is set and the store answers shows on Plugins once it is asked.
  detect: async (_sys, o) => ({ status: 'available', detail: `the remote memory store at ${o.url}` }),
  async create(ctx, o) {
    const backend = createRemoteMemory({ url: o.url, intervalMs: o.intervalSeconds * 1000, key: () => ctx.memoryKey?.(), logger: ctx.logger });
    await backend.sync();
    return backend;
  },
};

export default httpMemory;
