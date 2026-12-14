// Helper runs (issues #3318, #3362): the jobs the hopper starts for its own support work — a waiting room watcher run, a
// conductor turn. The rule is `isHelperRun` of src/domain/helper-runs.ts; the UI imports nothing of src/ at runtime, so its
// labels are here too, kept in step by test/ui/helper-runs.test.ts. No job count, no ended list, no throughput chart and
// no lane timeline counts a helper run as a job; the room log, the watcher trail and the direct queries show them.
import type { Job } from './wire.ts';

/** The routing labels that mark a helper run's job: a watcher run's, a conductor turn's. */
export const HELPER_RUN_LABELS: readonly string[] = ['hopper:room-watcher', 'hopper:conductor'];

/** Whether `job` is a helper run: its item has the label of a helper. */
export const isHelperRun = (job: Pick<Job, 'source'>): boolean => job.source?.labels?.some((l) => HELPER_RUN_LABELS.includes(l)) ?? false;
