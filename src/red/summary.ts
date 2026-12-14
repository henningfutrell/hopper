// The health list summaries /api/health answers (issue #3405, design.md "The health list"): the health route reads no store,
// so it answers the last summary kept for its key — the user, and whether the reader sees the instance's component
// watchers — and starts a read of the list in the background when that summary is older than the fresh time, or there is
// none yet. The read starts after the health answer, never inside it. One read at a time per key. A read that fails keeps
// the summary before. GET /api/red keeps the list it read.
import { redSummaryOf, type RedList, type RedSummary } from '../domain/red.ts';

export interface RedSummaries {
  /** The last summary of `key`, if any; starts `read` in the background when it is stale. Never waits on the read. */
  peek(key: string, read: () => Promise<RedList>): RedSummary | undefined;
  /** Keeps the summary of a list read now. */
  keep(key: string, list: RedList): void;
}

/** How long a summary is fresh: a health ask after it reads the list again. */
export const RED_SUMMARY_FRESH_MS = 60_000;

export function createRedSummaries(o: { now: () => number; freshMs?: number }): RedSummaries {
  const fresh = o.freshMs ?? RED_SUMMARY_FRESH_MS;
  const kept = new Map<string, { summary: RedSummary; readAt: number }>();
  const reading = new Set<string>();
  const keep = (key: string, list: RedList) => { kept.set(key, { summary: redSummaryOf(list), readAt: o.now() }); };
  return {
    keep,
    peek(key, read) {
      const k = kept.get(key);
      if (!reading.has(key) && (!k || o.now() - k.readAt >= fresh)) {
        reading.add(key);
        // After the health answer: the list's store reads never run inside the health route.
        setImmediate(() => {
          let p: Promise<RedList>;
          try { p = read(); } catch (e) { p = Promise.reject(e as Error); }
          void p.then((l) => keep(key, l), () => {}).finally(() => reading.delete(key));
        });
      }
      return k?.summary;
    },
  };
}
