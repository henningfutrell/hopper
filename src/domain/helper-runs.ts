// Helper runs (issue #3318): the jobs the hopper starts for its own support work — a waiting room watcher run (issue #3026),
// a conductor turn (issue #3177). Each is a look-only direct query with the routing label of its helper. The one rule every
// view reads: the Jobs page and the job graph leave them out, and so do the job totals, the lane timeline and lane
// reliability (issue #3362); the room log, the watcher trail and the direct queries show
// them. A conductor worker job (`hopper:conductor-worker`) does work for a person, and is no helper run. Pure.
import { CONDUCTOR_TURN_LABEL } from './conductors.ts';
import { WATCHER_RUN_LABEL } from './room-watcher-run.ts';
import type { Job } from './types.ts';

/** The routing labels that mark a helper run's job. */
export const HELPER_RUN_LABELS: readonly string[] = [WATCHER_RUN_LABEL, CONDUCTOR_TURN_LABEL];

/** Whether `job` is a helper run: its item has the label of a helper. */
export const isHelperRun = (job: Pick<Job, 'source'>): boolean => job.source?.labels?.some((l) => HELPER_RUN_LABELS.includes(l)) ?? false;

/** The ids of the helper runs among `jobs` (issue #3362): what a stat read from the event log leaves out. */
export const helperRunIds = (jobs: Iterable<Pick<Job, 'id' | 'source'>>): Set<string> => new Set([...jobs].filter(isHelperRun).map((j) => j.id));
