// Stuck problems (issue #3348, design.md "Stuck problems"): no problem holds jobs for good. A problem that holds jobs
// and whose cause nothing saw again — no job joined it, its check did not see the cause — for `stuckAfterMin` is stuck:
// it lets one probe job through, a job it holds, or a failed job it holds run again. The probe finished: its cause is
// gone, and the problem resolves (`by: 'probe'`), so every job it holds runs. The probe failed the same way (it joined
// the problem): the cause is seen again, and the next probe waits twice as long. It failed another way, or could not
// run: the next probe waits the stuck time again. An account at its limit resolves at its reset time (issue #2897),
// never by a probe. Only the sweep's holder runs it.
import type { UserStore } from '../domain/ports.ts';
import type { FailureSettings, Job, Problem, ProblemBlock } from '../domain/types.ts';
import { HEAP_ABORT_CAUSE } from './heap-pattern.ts';
import { HOPPER_BUG_CAUSE } from './hopper-bug.ts';
import { releasable } from './view.ts';

const MIN_MS = 60_000;
/** The wait before a probe doubles with each probe that failed the same way, at most this many times (16× the stuck time). */
const MAX_DOUBLINGS = 4;
const ENDED: ReadonlySet<Job['status']> = new Set(['finished', 'failed', 'cancelled', 'rejected']);
/** A probe job that runs: its end decides. Any other status not ended (held, queued, parked, waiting): it gives up after the stuck time. */
const AT_WORK: ReadonlySet<Job['status']> = new Set(['claimed', 'running']);

/**
 * Whether an open problem holds the jobs of its scope: a Recurring problem (`general`) holds only its own jobs (issue
 * #637), and so do a hopper bug's (issue #1147) and a heap abort pattern's (issue #2722).
 */
export const holdsScope = (p: Problem): boolean => p.status === 'open' && !p.general && p.causeId !== HOPPER_BUG_CAUSE && p.causeId !== HEAP_ABORT_CAUSE;

/** What the decider reads of an open problem: its probe job is not held by it. */
export const blockOf = (p: Problem): ProblemBlock => ({
  id: p.id, title: p.title, ...p.scope, ...(p.limit ? { limit: true as const } : {}), ...(p.probe?.jobId ? { except: [p.probe.jobId] } : {}),
});

const stuckMs = (s: FailureSettings): number => s.stuckAfterMin * MIN_MS;
const seenAt = (p: Problem): number => Date.parse(p.confirmedAt ?? p.openedAt);

/** Whether a problem is stuck, as the Failures view shows it: it holds its scope, and its cause was not seen for the stuck time. */
export const isStuck = (p: Problem, s: FailureSettings, now: Date): boolean =>
  holdsScope(p) && !p.limit && (p.probe !== undefined || now.getTime() - seenAt(p) >= stuckMs(s));

/** Whether a stuck problem's next probe is due: the stuck time after its cause was last seen or its last probe, doubled by each same-way failure. */
function probeDue(p: Problem, s: FailureSettings, now: Date): boolean {
  if (!holdsScope(p) || p.limit || p.probe) return false;
  const since = Math.max(seenAt(p), p.probedAt ? Date.parse(p.probedAt) : 0);
  return now.getTime() - since >= stuckMs(s) * 2 ** Math.min(p.probes ?? 0, MAX_DOUBLINGS);
}

/** A job the problem holds now: the decider's hold names it. Oldest first, as the queue lists them. */
const heldJob = (store: Pick<UserStore, 'jobs'>, p: Problem): Job | undefined =>
  store.jobs.list({ status: ['held'] }).filter((j) => j.holdReason?.startsWith(`held by problem: ${p.title}`) && j.pendingAnswer === undefined).at(-1);

export interface StuckProblemsDeps {
  store: UserStore;
  now(): Date;
  settings(): FailureSettings;
  /** Resolve the problem as its probe's: every job it holds runs again. */
  resolve(problemId: string): void;
  /** Ask for a Decision: a probe job may start. */
  trigger(reason: string): void;
}

export function createStuckProblems(d: StuckProblemsDeps) {
  const { store } = d;
  const update = (p: Problem, patch: Partial<Problem>): void => { store.problems.update(p.id, { ...patch, updatedAt: d.now().toISOString() }); };

  /** The probe job of a released failure, once its run again made it; undefined: not yet. False: the run again was refused. */
  function probeJobOf(p: Problem): string | undefined | false {
    if (p.probe?.jobId) return p.probe.jobId;
    const r = p.probe?.recordId ? store.failures.get(p.probe.recordId) : undefined;
    if (r?.nextJobId) return r.nextJobId;
    return r?.pending ? undefined : false;
  }

  /** Follow a probe: its end resolves the problem, or counts a failure the same way; one that cannot run is given up. */
  function follow(p: Problem): void {
    const jobId = probeJobOf(p);
    if (jobId === undefined) return;
    const job = jobId === false ? undefined : store.jobs.get(jobId);
    if (!job) { update(p, { probe: undefined }); return; }
    if (!p.probe!.jobId) { update(p, { probe: { ...p.probe!, jobId: job.id } }); d.trigger('failure.probe'); return; }
    if (job.status === 'finished') { d.resolve(p.id); return; }
    if (job.status === 'failed') {
      if (p.jobIds.includes(job.id)) update(p, { probe: undefined, probes: (p.probes ?? 0) + 1 });
      else if (job.assessment) update(p, { probe: undefined });
      return;
    }
    if (ENDED.has(job.status) || (!AT_WORK.has(job.status) && d.now().getTime() - Date.parse(p.probe!.at) >= stuckMs(d.settings()))) update(p, { probe: undefined });
  }

  /** Let one job through: one it holds now, else a failed job it holds, run again. None: it holds nothing, and waits. */
  function probe(p: Problem): void {
    const at = d.now().toISOString();
    const job = heldJob(store, p);
    if (job) {
      update(p, { probe: { jobId: job.id, at }, probedAt: at });
      d.trigger('failure.probe');
      return;
    }
    const record = releasable(store, p.id)[0];
    if (!record) return;
    store.failures.update(record.id, { pending: 'release', pendingAt: at });
    update(p, { probe: { recordId: record.id, at }, probedAt: at });
  }

  return {
    /** One pass over the open problems. */
    run(): void {
      const s = d.settings(), now = d.now();
      for (const p of store.problems.list({ status: 'open' })) {
        if (p.probe) follow(p);
        else if (probeDue(p, s, now)) store.tx(() => probe(p));
      }
    },
  };
}
