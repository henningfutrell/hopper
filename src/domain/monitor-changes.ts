// The change predicate of the wake-on-change monitors, as keys (issue #3175 part 8, design.md "Wake-on-change monitors").
// Each monitor kind names its meaningful changes; the monitor settings name, for each kind, the changes that wake a job. A
// change not named moves the check's mark and wakes no job, so the same state never wakes it later. The end of what the
// monitor watches (`ENDED`: merged, closed, gone) is no key: it always wakes the job, as nothing is left to wait for. A
// Signal has one change only, a new Signal, so it has no keys: turn the kind off to stop it. Pure.
import type { MonitorMark, MonitorOutcome } from './monitors.ts';

/** Each kind's meaningful changes, in the order the docs and the UI name them. */
export const MONITOR_CHANGES = {
  pull_request: ['review', 'checks_passed', 'checks_failed', 'commits', 'conflicts', 'draft', 'ready'],
  issue: ['comment', 'labels', 'assigned', 'edited'],
  branch: ['checks_passed', 'checks_failed'],
  deployment: ['started', 'in_progress', 'succeeded', 'failed', 'inactive', 'other'],
} as const satisfies Record<string, readonly string[]>;

/** The monitor kinds with changes to name. */
export type ChangeKind = keyof typeof MONITOR_CHANGES;
export const CHANGE_KINDS = Object.keys(MONITOR_CHANGES) as ChangeKind[];

/** The end of what a monitor watches: always wakes. */
export const ENDED = 'ended';

/** A meaningful change: the keys it is (a new deployment that already failed is `started` and `failed`), and what the job is told. */
export interface MonitorChange { keys: string[]; says: string }

export const change = (says: string, ...keys: string[]): MonitorChange => ({ keys, says });

/** The changes that wake a job: an end, or one with a key `wakeOn` names. `wakeOn` absent: every change. */
const wakes = (k: string, wakeOn: readonly string[] | undefined): boolean => wakeOn === undefined || k === ENDED || wakeOn.includes(k);
export const waking = (changes: MonitorChange[], wakeOn: readonly string[] | undefined): MonitorChange[] => changes.filter((c) => c.keys.some((k) => wakes(k, wakeOn)));

/**
 * A monitor's outcome from the changes it found to the new mark `next`: met when one wakes the job, with only those told and
 * the keys that woke it (part 9);
 * else not met, and the mark moves. `hadMark`: the check kept a mark before.
 */
export function changeOutcome(url: string, changes: MonitorChange[], wakeOn: readonly string[] | undefined, hadMark: boolean, next: MonitorMark): MonitorOutcome {
  const wake = waking(changes, wakeOn);
  if (wake.length > 0) {
    const keys = [...new Set(wake.flatMap((c) => c.keys.filter((k) => wakes(k, wakeOn))))];
    return { met: true, note: `${url} changed: ${wake.map((c) => c.says).join('; ')}`, mark: next, keys };
  }
  const skipped = changes.length > 0 ? ` (not set to wake on: ${[...new Set(changes.flatMap((c) => c.keys))].join(', ')})` : '';
  return { met: false, result: `${url} ${hadMark ? 'changed, but in no way that wakes the job' : 'observed'}${skipped} (fingerprint ${next.fingerprint})`, mark: next };
}
