// In flight (issues #1113, #1164): which items the header's badge, the dashboard and the Jobs view count as in flight, from
// the work-item ledger's rows (`work-items.ts`, which re-exports it). Pure.
import type { PullRequestWait, WorkItem, WorkItemState } from './work-items.ts';

/** The waits of an open pull request that keep its item in flight (issue #1113): its checks run, a job fixes them, or the merge. */
export const IN_FLIGHT_WAITS: readonly PullRequestWait[] = ['checks_running', 'fixing_checks', 'merge'];
/** The states an item in flight can be in: what the ledger reads to count them. */
export const IN_FLIGHT_STATES: readonly WorkItemState[] = ['working', 'pr_open'];

/**
 * The parts of in flight (issue #1164): `running`, a job at work on it; `ownCommand`, its job waits on its own background
 * command (it holds its lane: running work); `pullRequests`, its pull request is open with its checks running, its checks
 * being fixed, or waiting on the merge.
 */
export const IN_FLIGHT_PARTS = ['running', 'ownCommand', 'pullRequests'] as const;
export type InFlightPart = typeof IN_FLIGHT_PARTS[number];

/** How many items are in flight, and in each part: the one count the header's badge and the dashboard read (`GET /api/queue`). */
export type InFlight = { total: number } & Record<InFlightPart, number>;

/**
 * Which part of in flight the item is in (issue #1113, #1164), else undefined. A job's own command wait is the only own
 * wait in `working`; any other is `waiting_outside` and holds no lane. A draft or merge conflicts wait on a fix, not on
 * the run; a pull request whose wait the follow never read is not counted, so an item the follow lost never stays in flight.
 * The one rule the header's badge, the dashboard and the Jobs view's filter read.
 */
export function inFlightPartOf(i: Pick<WorkItem, 'state' | 'pullRequestWait' | 'waitingOn'>): InFlightPart | undefined {
  if (i.state === 'working') return i.waitingOn === undefined ? 'running' : 'ownCommand';
  return i.state === 'pr_open' && i.pullRequestWait !== undefined && IN_FLIGHT_WAITS.includes(i.pullRequestWait) ? 'pullRequests' : undefined;
}

/** Whether the item is in flight (`inFlightPartOf`). */
export const isInFlight = (i: Pick<WorkItem, 'state' | 'pullRequestWait' | 'waitingOn'>): boolean => inFlightPartOf(i) !== undefined;

/** How many items are in flight, and in each part. */
export function inFlightOf(items: Iterable<Pick<WorkItem, 'state' | 'pullRequestWait' | 'waitingOn'>>): InFlight {
  const out: InFlight = { total: 0, running: 0, ownCommand: 0, pullRequests: 0 };
  for (const i of items) {
    const part = inFlightPartOf(i);
    if (part === undefined) continue;
    out[part]++;
    out.total++;
  }
  return out;
}
