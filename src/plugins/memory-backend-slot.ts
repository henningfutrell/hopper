// The memory-backend role's one slot (issue #3174 part 3, design.md "The memory backend"): the instance the plugins config
// names (absent: the built-in `database`), answered through a live MemoryBackend swapped between calls. A backend that
// cannot run is stood in for by the database; one whose call throws has that call answered by the database, the reason
// kept for /api/plugins. The call sites — learning, the offer, promotion, the views — read only the live backend.
import type { MemoryBackend } from '../domain/repo-memory.ts';
import type { Detection, InstanceSpec, MemoryBackendStatus } from '../domain/types.ts';
import { instantiate, type SlotDeps } from './router-slot.ts';

/** What an absent `memoryBackend` section means. Never written to a fresh store's plugins config: a build before reads it. */
export const DATABASE_MEMORY: InstanceSpec = { name: 'database', plugin: 'database' };

export interface BuiltMemoryBackend {
  spec: InstanceSpec;
  /** Absent: it cannot run (`fallback` says why); the database answers. */
  backend?: MemoryBackend;
  plugin: string;
  detection: Detection;
  fallback?: string;
}

const message = (e: unknown): string => (e instanceof Error ? e.message : String(e));

export async function buildMemoryBackend(spec: InstanceSpec, deps: SlotDeps): Promise<BuiltMemoryBackend> {
  const built = await instantiate('memory-backend', spec, deps);
  if (built.ok) return { spec, backend: built.instance, plugin: built.plugin, detection: built.detection };
  deps.logger.warn(`hopper: memory backend ${spec.name} (${spec.plugin}) unavailable, using the database: ${built.why}`);
  return { spec, plugin: DATABASE_MEMORY.plugin, detection: built.detection, fallback: built.why };
}

export interface LiveMemoryBackend {
  backend: MemoryBackend;
  current(): BuiltMemoryBackend;
  /** Build the instance `spec` names, unless it is the one now; swapped in between calls. */
  follow(spec: InstanceSpec, deps: SlotDeps): Promise<void>;
  status(): MemoryBackendStatus;
  /** Stops the current instance's syncs (the hopper stops). */
  close(): void;
}

/** The memory backend of a host given no database store (a test of the host alone): it keeps nothing. */
const NO_MEMORY: MemoryBackend = { list: () => [], get: () => undefined, put: () => { throw new Error('no store of the memory entries'); }, remove: () => false };

/**
 * The live backend; `database` answers until the plugins config is read, for a backend that cannot run, and for a call
 * that throws.
 */
export function createLiveMemoryBackend(given: MemoryBackend | undefined, logger: SlotDeps['logger']): LiveMemoryBackend {
  const database = given ?? NO_MEMORY;
  let current: BuiltMemoryBackend = { spec: DATABASE_MEMORY, backend: database, plugin: DATABASE_MEMORY.plugin, detection: { status: 'available' } };
  /** Set while the current instance's last call threw. */
  let callFallback: string | undefined;
  const call = <T>(what: string, fn: (b: MemoryBackend) => T): T => {
    const c = current;
    if (!c.backend || c.backend === database) return fn(database);
    try {
      const out = fn(c.backend);
      if (c === current) callFallback = undefined;
      return out;
    } catch (e) {
      const reason = `memory backend ${c.spec.name} ${what} failed: ${message(e)}; the database answered`;
      if (c === current && reason !== callFallback) logger.warn(`hopper: ${reason}`);
      if (c === current) callFallback = reason;
      return fn(database);
    }
  };
  const backend: MemoryBackend = {
    list: (repo) => call('list', (b) => b.list(repo)),
    get: (id) => call('get', (b) => b.get(id)),
    put: (e) => call('put', (b) => b.put(e)),
    remove: (id) => call('remove', (b) => b.remove(id)),
  };
  return {
    backend,
    current: () => current,
    async follow(spec, deps) {
      if (JSON.stringify(spec) === JSON.stringify(current.spec)) return;
      const built = await buildMemoryBackend(spec, deps);
      if (current.backend !== database) current.backend?.close?.();
      current = built;
      callFallback = undefined;
      logger.info(`hopper: memory backend ${spec.name} (${built.plugin}${built.fallback ? ', fallback' : ''})`);
    },
    close() {
      if (current.backend !== database) current.backend?.close?.();
    },
    status() {
      const { spec, plugin, detection, fallback } = current;
      const reason = fallback ?? callFallback;
      return { instance: spec, detection, active: plugin, fallback: reason !== undefined, ...(reason === undefined ? {} : { reason }) };
    },
  };
}
