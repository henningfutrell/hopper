// A conductor's isolated memory (issue #3177 part 6, design.md "Conductors: isolated memory"): each conductor keeps its own
// memory store on the memory plane (issue #3174), beside the repositories' stores. Its entries are memory entries in the store
// `conductor:<its id>` (issue #3174 part 6, src/domain/memory-stores.ts): no job's repository (`owner/name`) names it, so they
// are offered only to that conductor's own turns, never to another job or to another conductor. Its turns learn into it from the
// memory lines of their answers, staged and promoted as any job's entry is. Pure: the key, and what a turn is told.
import { MEMORY_LINES_MAX, memoryShortId, type MemoryEntry, type MemorySettings } from './repo-memory.ts';

const PREFIX = 'conductor:';

/** The key of conductor `id`'s own memory store. */
export const conductorMemoryKey = (id: string): string => `${PREFIX}${id}`;

/** Whether `repo` is the key of a conductor's store, not a repository. */
export const isConductorMemory = (repo: string): boolean => repo.startsWith(PREFIX);

/** Whether a conductor keeps and is told its memory: on unless it, or the user's memory, is off. */
export const conductorMemoryOn = (c: { memory?: boolean }, s: Pick<MemorySettings, 'on'>): boolean => c.memory !== false && s.on;

/**
 * What a turn is told of its store: the entries it is offered (`memoryOffer`), that no other job or conductor is told them,
 * and how to keep one. `approval`: a person approves each entry first. `kinds`: the kinds it may write, as a list.
 */
export function conductorMemoryText(offer: { entries: MemoryEntry[]; left: number }, approval: boolean, kinds: string): string {
  const head = offer.entries.length === 0
    ? '[hopper conductor memory] The hopper keeps no memory entry of yours yet.'
    : [
      `[hopper conductor memory] What your earlier turns learned${approval ? ', each approved by a person' : ''}: one memory entry a line, its id first.`,
      ...offer.entries.map((e) => `- ${memoryShortId(e.id)} (${e.kind}${e.area ? `, ${e.area}` : ''}) ${e.text}`),
      ...(offer.left > 0 ? [`(${offer.left} more ${offer.left === 1 ? 'entry does' : 'entries do'} not fit.)`] : []),
    ].join('\n');
  return [
    head,
    'Your own memory store is told to no other job and no other conductor, and not to your workers either. The entries above can also come from the global store and from private stores that name you as a reader.',
    `To keep what a later turn of yours needs, add one line to your answer: HOPPER_MEMORY <kind>: <text>, a kind of ${kinds}. When an entry above is wrong now, write HOPPER_MEMORY_WRONG <its id>: <why>. At most ${MEMORY_LINES_MAX} lines; never a secret, a person's name or a machine detail.`,
  ].join('\n');
}
