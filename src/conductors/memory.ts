// A conductor's isolated memory (issue #3177 part 6, design.md "Conductors: isolated memory"): its turns learn into its own
// store on the memory plane, and only its own turns are told that store's entries. The store is the user's memory entries
// under the key `conductor:<its id>` (src/domain/conductor-memory.ts), so the repository memory's staging, promotion,
// retraction and a person's acts apply to it unchanged, and no job of a repository is offered it. A turn also reads the
// global store and each private store whose readers name the conductor (issue #3174 part 6, `memoryStoresFor`), never
// another conductor's. No I/O but the user's store.
import { conductorMemoryKey, conductorMemoryOn, conductorMemoryText } from '../domain/conductor-memory.ts';
import type { Conductor } from '../domain/conductors.ts';
import { MEMORY_JOB_KINDS, memoryJobLearns, memoryLayersFor } from '../domain/memory-layers.ts';
import { memoryFor } from '../domain/repo-memory.ts';
import type { UserStore } from '../domain/store.ts';
import type { Job } from '../domain/types.ts';
import { learnInto, readMemorySettings, recordOffer, storesOffer, type LearnStore } from '../repo-memory/index.ts';

type Store = Pick<UserStore, 'memoryEntries' | 'events' | 'config' | 'tx'>;

/** What a turn is told of its conductor's store, and how to record the offer on the turn's job once it is made. */
export interface ConductorMemoryOffer { text: string; record(jobId: string): void }

/** The offer of the stores `c` reads to its next turn; undefined when `c`, or the user's memory, is off. */
export function offerConductorMemory(store: Store, c: Pick<Conductor, 'id' | 'memory'>, now: Date): ConductorMemoryOffer | undefined {
  const settings = readMemorySettings(store);
  if (!conductorMemoryOn(c, settings)) return undefined;
  const key = conductorMemoryKey(c.id);
  const { stores, offer } = storesOffer(store, settings, { conductor: c.id }, now);
  const layers = memoryLayersFor(settings, key);
  const kinds = MEMORY_JOB_KINDS.filter((k) => memoryJobLearns(k, layers)).join(', ');
  return { text: conductorMemoryText(offer, memoryFor(settings, key).approval, kinds), record: (jobId) => recordOffer(store, jobId, { conductor: c.id, stores }, offer) };
}

/** What turn `job` of `c` learned from its answer, into `c`'s own store only; nothing when `c`, or the user's memory, is off. */
export function learnConductorMemory(store: LearnStore, c: Pick<Conductor, 'id' | 'memory'>, job: Pick<Job, 'id' | 'source' | 'stamp'>, answer: string, at: string, newId: () => string): void {
  if (conductorMemoryOn(c, readMemorySettings(store))) learnInto(store, conductorMemoryKey(c.id), job, answer, at, newId);
}
