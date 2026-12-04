// The memory backend key (issue #3174 part 7, design.md "A memory backend kept outside the hopper"): the credential a memory
// backend kept outside the hopper sends to its remote store, the user's system secret `memory-backend-key`. Opened at each
// call to the store, in the hopper's own process only — never a job, a machine or a box —, so a key set, replaced or removed
// applies at the next call. An admin sets it on Repository memory, by the API or the operator CLI
// (`POST /ui/api/memory-backend-key`): while the plugins config names the `http` memory backend it is checked once against
// that store before it is kept; one that fails is not kept.
import type { ConfigRecords } from '../domain/ports.ts';
import type { MemoryBackendKeyView } from '../domain/repo-memory.ts';
import { checkMemoryKey } from '../plugins/memory-backend/http/index.ts';
import { PLUGINS, loadPluginsConfig } from '../plugins/plugins-config.ts';
import { maskSecret } from '../secrets/mask.ts';
import type { SystemChanger, SystemResult, SystemSecrets } from '../vault/system.ts';

const NAME = 'memory-backend-key';
/** The read purpose its open names in the vault's read event. */
const PURPOSE = 'the memory backend';

/** The key now, for the plugin context (`memoryKey`); undefined when none is set. */
export const memoryKeyOf = (system: Pick<SystemSecrets, 'open'>) => (): string | undefined => system.open(NAME, PURPOSE);

export type MemoryBackendKeyResult = { ok: true; view: MemoryBackendKeyView } | Exclude<SystemResult, { ok: true }>;

/** The memory backend key's view, set and remove: never the key. */
export interface MemoryBackendKey {
  view(): MemoryBackendKeyView;
  /** Checks `value` once against the remote store the plugins config names, if any, then keeps it in place of any key kept. */
  set(value: string, who: SystemChanger): Promise<MemoryBackendKeyResult>;
  remove(who: SystemChanger): Promise<MemoryBackendKeyResult>;
}

/** The `url` of the `http` memory backend the plugins config names; undefined when it names another. */
export function memoryStoreUrl(config: Pick<ConfigRecords, 'read'>): string | undefined {
  const c = loadPluginsConfig(config.read(PLUGINS));
  const spec = 'memoryBackend' in c ? c.memoryBackend : undefined;
  const url = spec?.plugin === 'http' ? spec.options?.url : undefined;
  return typeof url === 'string' && url ? url : undefined;
}

export function createMemoryBackendKey(o: { system: Pick<SystemSecrets, 'meta' | 'set' | 'remove' | 'problem'>; config: Pick<ConfigRecords, 'read'> }): MemoryBackendKey {
  function view(): MemoryBackendKeyView {
    const meta = o.system.meta(NAME);
    const problem = o.system.problem();
    return {
      set: meta !== undefined,
      ...(meta ? { ...(meta.last4 ? { last4: meta.last4 } : {}), setAt: meta.setAt, setBy: meta.setBy } : {}),
      ...(problem ? { problem } : {}),
    };
  }
  const done = (r: SystemResult): MemoryBackendKeyResult => (r.ok ? { ok: true, view: view() } : r);
  return {
    view,
    async set(raw, who) {
      const value = raw.trim();
      if (!value) return { ok: false, code: 'invalid', error: 'the key is empty' };
      const cannot = o.system.problem();
      if (cannot) return { ok: false, code: 'unavailable', error: cannot };
      const url = memoryStoreUrl(o.config);
      const checked = url ? await checkMemoryKey(url, value) : { ok: true as const };
      if (!checked.ok) return { ok: false, code: 'invalid', error: `the key was not saved: the check against the memory store failed: ${maskSecret(checked.why, value, 'memory backend key')}` };
      return done(await o.system.set(NAME, value, who));
    },
    async remove(who) {
      return done(await o.system.remove(NAME, who));
    },
  };
}
