// Memory stores (issue #3174 part 6, design.md "Memory stores"): every memory entry is in exactly one store, and a job or a
// conductor's turn reads only the stores it is authorized for. A repository's store (`owner/name`, every entry before this
// part) is read by the jobs of that repository; an org store (`org:<owner>`) by the jobs of the owner's repositories; the
// global store (`global`) by every job and every conductor's turn; a conductor's store (`conductor:<id>`) by that
// conductor's turns only; a private store (`private:<name>`, a member's or a bot's) only by the readers the settings name.
// A job writes only into its own staging tier: the store of its repository, or its conductor's. Pure.
import type { MemoryEntry } from './repo-memory.ts';

/** The kinds of memory store. */
export const MEMORY_SCOPES = ['repo', 'org', 'global', 'conductor', 'private'] as const;
export type MemoryScope = typeof MEMORY_SCOPES[number];

/** The key of the global store. */
export const GLOBAL_MEMORY = 'global';

/** Who is offered memory: a job of a repository, or a turn of a conductor. */
export type MemoryReader = { repo: string } | { conductor: string };

/** A private store's setting: who reads it, each `owner/name`, `owner/*` or `conductor:<id>`. */
export interface MemoryStoreSetting { readers: string[] }

const REPO = /^[a-z0-9_.-]+\/[a-z0-9_.-]+$/;
const OWNER = /^[a-z0-9_.-]+$/;
const NAME = /^[a-z0-9_.-]{1,64}$/;
const READER = /^(?:[a-z0-9_.-]+\/(?:[a-z0-9_.-]+|\*)|conductor:[a-z0-9_.-]{1,64})$/;

/** The kind of store `key` names, or undefined when it names none. Keys are lowercase. */
export function memoryScopeOf(key: string): MemoryScope | undefined {
  if (key === GLOBAL_MEMORY) return 'global';
  if (REPO.test(key)) return 'repo';
  const [scope, rest = ''] = [key.slice(0, key.indexOf(':')), key.slice(key.indexOf(':') + 1)];
  if (scope === 'org' && OWNER.test(rest)) return 'org';
  if ((scope === 'conductor' || scope === 'private') && NAME.test(rest)) return scope;
  return undefined;
}

/** `key` as stores keep it (lowercase), or undefined when it names no store. */
export const memoryStoreKeyOf = (key: string | undefined): string | undefined => {
  const k = key?.trim().toLowerCase();
  return k && memoryScopeOf(k) ? k : undefined;
};

/** The key of the store entry `e` is in: its `store`, else its repository's. */
export const memoryStoreOf = (e: Pick<MemoryEntry, 'repo' | 'store'>): string => e.store ?? e.repo ?? '';

/** The fields that place an entry in the store `key`: a repository's store is its `repo`, any other its `store`. */
export const memoryPlace = (key: string): { repo: string } | { store: string } => (memoryScopeOf(key) === 'repo' ? { repo: key } : { store: key });

/** The repository whose settings apply to an entry of `key` (its layers): a repository store's own, else none (''). */
export const memorySettingsRepo = (key: string): string => (memoryScopeOf(key) === 'repo' ? key : '');

/** Why `raw` cannot be the settings' `stores`, or undefined: a map of private store to its readers. */
export function memoryStoresProblem(raw: unknown): string | undefined {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return 'stores is a map of private store to its setting';
  if (Object.keys(raw).length > 50) return 'at most 50 private stores have a setting';
  for (const [key, s] of Object.entries(raw as Record<string, unknown>)) {
    if (key !== key.toLowerCase() || memoryScopeOf(key) !== 'private') return `${key} is no private store: write private:<name>, in lowercase`;
    const readers = (s as { readers?: unknown } | null)?.readers;
    if (typeof s !== 'object' || s === null || Object.keys(s).some((k) => k !== 'readers') || !Array.isArray(readers)) return `the setting of ${key} holds only readers, a list`;
    if (readers.length > 50) return `${key} has at most 50 readers`;
    const bad = readers.find((r) => typeof r !== 'string' || !READER.test(r));
    if (bad !== undefined) return `${String(bad)} is no reader of ${key}: write owner/name, owner/* or conductor:<id>, in lowercase`;
  }
  return undefined;
}

/** The reader's own key: its repository, or `conductor:<id>`. */
export const memoryReaderKey = (r: MemoryReader): string => ('repo' in r ? r.repo.toLowerCase() : `conductor:${r.conductor.toLowerCase()}`);

/**
 * The stores `reader` reads, its own first: a job its repository's, its owner's org store and the global store; a
 * conductor's turn its own and the global store; and each private store whose readers name it (its repository, its owner as
 * `owner/*`, or `conductor:<id>`). No other store: a private or a conductor's store not named here is never offered.
 */
export function memoryStoresFor(stores: Record<string, MemoryStoreSetting> | undefined, reader: MemoryReader): string[] {
  const own = memoryReaderKey(reader);
  const names = 'repo' in reader ? [own, `${own.split('/')[0]}/*`] : [own];
  const shared = 'repo' in reader ? [own, `org:${own.split('/')[0]}`, GLOBAL_MEMORY] : [own, GLOBAL_MEMORY];
  const granted = Object.entries(stores ?? {}).filter(([, s]) => s.readers.some((r) => names.includes(r))).map(([k]) => k).sort();
  return [...shared, ...granted];
}

/** The store a reader's own lines are staged in: its repository's, or its conductor's. */
export const memoryWriteStore = (reader: MemoryReader): string => memoryReaderKey(reader);
