// The waiting room watcher's routine check (issue #3580, design.md "The waiting room watcher: its routine check"): when what
// the watcher reads changed, the hopper itself applies the clear rules — it promotes a ready job that no other job of its
// repository can conflict with — and starts an agent run only when a job that entered or changed in the room needs
// judgment: another job of its repository is in the room or at work (a duplicate, an overlap, a dependency or a conflict is
// possible), or its Signal shares an entity with another job's (a join is possible). An unchanged room starts no run. Pure.
import type { WatcherContext } from './room-watcher-context.ts';
import type { WatcherActInput } from './room-watcher.ts';
import type { RelatedJobs } from './signals.ts';
import type { RoomEntry } from './waiting-room.ts';

/** The most lines of judgment a check keeps; the rest are counted on the last line. */
export const MAX_JUDGMENTS = 20;

/** The reason of a routine promotion. */
export const ROUTINE_PROMOTE_REASON = 'ready, and no other job of its repository is in the room or at work';

/** What a routine check found: the clear acts the hopper proposes itself, and why an agent run is needed (empty: none). */
export interface RoutineCheck { acts: WatcherActInput[]; judgment: string[] }

/** The jobs of the room whose hash is new or differs from `baseline`: all of them with no baseline. */
export function changedInRoom(baseline: WatcherContext | undefined, now: WatcherContext): Set<string> {
  return new Set(Object.keys(now.room).filter((id) => !baseline || baseline.room[id] !== now.room[id]));
}

const repoOf = (e: { repo?: string }): string | undefined => e.repo?.toLowerCase();

/**
 * The routine check of `room` (the jobs the watcher gardens, in the room order) beside the jobs at work. `changed`: the room's
 * jobs that entered or changed since the last check. `related`: the groups of jobs whose Signals share an entity link.
 * `pending`: the jobs with an act a person has not answered yet, which the check does not propose again. `names`: a job's
 * issue or title, for its line of judgment.
 */
export function routineCheck(o: {
  room: readonly RoomEntry[]; atWork: readonly { jobId: string; repo?: string }[]; changed: ReadonlySet<string>;
  related: readonly RelatedJobs[]; pending: ReadonlySet<string>; names: ReadonlyMap<string, string>;
}): RoutineCheck {
  const inRelated = new Set(o.related.filter((g) => g.jobIds.length > 1).flatMap((g) => g.jobIds));
  const peers = (e: RoomEntry): { room: number; atWork: number } => {
    const repo = repoOf(e);
    if (!repo) return { room: 0, atWork: 0 };
    return { room: o.room.filter((x) => x.jobId !== e.jobId && repoOf(x) === repo).length, atWork: o.atWork.filter((w) => w.jobId !== e.jobId && repoOf(w) === repo).length };
  };
  const name = (id: string): string => o.names.get(id) ?? `job ${id.slice(0, 8)}`;
  const acts: WatcherActInput[] = [];
  const judgment: string[] = [];
  for (const e of o.room) {
    const p = peers(e), related = inRelated.has(e.jobId);
    const clear = p.room === 0 && p.atWork === 0 && !related;
    if (clear && e.kind === 'default' && !o.pending.has(e.jobId)) acts.push({ kind: 'promote', jobId: e.jobId, reason: ROUTINE_PROMOTE_REASON });
    if (clear || !o.changed.has(e.jobId)) continue;
    const why = [...(p.room ? [`${p.room} other job(s) of its repository in the room`] : []), ...(p.atWork ? [`${p.atWork} of its repository at work`] : []), ...(related ? ['its Signal shares an entity with another job'] : [])];
    judgment.push(`${name(e.jobId)}: ${why.join(', ')}`);
  }
  return { acts, judgment: judgment.length > MAX_JUDGMENTS ? [...judgment.slice(0, MAX_JUDGMENTS - 1), `and ${judgment.length - MAX_JUDGMENTS + 1} more`] : judgment };
}
