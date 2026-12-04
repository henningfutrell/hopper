// A joined job's item in the item saga (issue #3164 part 13, design.md "Signals: a joined job's item"): a job joined into
// another job in the waiting room is done with that work when the job it joined finishes (part 6). Its item is then one work
// item with the item of that job: it follows it (`WorkItem.follows`). This is how it moves. Pure: no I/O, no clock.
import { FOLLOW_WAIT, settled, type WorkItem, type WorkItemState } from './work-items.ts';

/** The states of the followed item a follower takes as its own: a pull request, a merge, an end. */
const MIRRORED: readonly WorkItemState[] = ['pr_open', 'partly_done', 'done', 'dropped'];

/** What a follower takes of the item it follows. */
const FIELDS = ['pullRequest', 'pullRequestState', 'pullRequestWait', 'wholeMerged', 'changeKind', 'waitingOn'] as const;

/**
 * The follower `f` after the item it follows, `k`, moved (`at`: when); undefined when `f` does not follow `k` or nothing
 * changes. At a pull request, merged or ended, `f` takes `k`'s state and pull request. At work, at a person, blocked or
 * failed, `f` waits on that work: the work is `k`'s, so a block or a failure is told once, on `k`.
 */
export function followItem(f: WorkItem, k: WorkItem, at: string): WorkItem | undefined {
  if (f.follows !== k.key || f.key === k.key) return undefined;
  const { state: _s, stateSince: _ss, version: _v, ...base } = f;
  const next: Omit<WorkItem, 'state' | 'stateSince' | 'version'> = { ...base };
  for (const field of FIELDS) delete next[field];
  for (const field of ['blockedCause', 'personAsked', 'failedJobId', 'noPullRequestEnds'] as const) delete next[field];
  if (MIRRORED.includes(k.state)) {
    next.eventState = k.state;
    for (const field of FIELDS) if (k[field] !== undefined) Object.assign(next, { [field]: k[field] });
  } else {
    next.eventState = 'waiting_outside';
    next.waitingOn = FOLLOW_WAIT;
  }
  const same = next.eventState === base.eventState && FIELDS.every((field) => next[field] === base[field]);
  if (same) return undefined;
  return settled(f, { ...next, eventAt: at, ...(k.movedBy ? { movedBy: k.movedBy } : {}) }, at);
}
