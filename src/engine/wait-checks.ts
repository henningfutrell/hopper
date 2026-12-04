// The wait sweeper (issue #1694, design.md "Wait checks"): on each engine tick, every job on its own wait gets its wait check
// (domain/wait-checks.ts) kept with its wait, and each check due is taken under a lease and tested. A condition met ends the
// wait (`job.wait_ended { by: hopper }`): the job is queued again and told why. Not met: tried again later, the time between
// doubling; past its deadline, overdue once (`job.wait_overdue`), a stuck item for a person, and checked each hour after.
// Idempotent: a check is written only by the lease's holder, and only while the job is on the same wait. A hopper that stops
// mid-check holds its lease until it ends (`LEASE_MS`); then any hopper on the same database takes the check. Part 2: a
// time the job named ends the wait at it, whatever its condition says; a wait on a pull request's checks reads them. Part 3:
// a wait on a pull request's review reads its reviews. Issue #2335: a recheck wakes the job at its time to look again.
// Issue #3175: a wake-on-change monitor reads its pull request, keeps the fingerprint of what it read with the check, and
// ends the wait only on a meaningful change; `job.wait_ended`'s `check` names the fingerprint it woke the job for. Part 2:
// a monitor on an issue reads the issue the same way. Part 3: a monitor on a branch reads its tip and the checks of it. Part 4: a
// monitor on the deployments to an environment reads the newest one and its newest status. Part 5: a monitor on the Signals about
// one entity link reads the newest one from the hopper's own database, with no source. Part 7: the monitor settings
// (monitor-settings.ts), read once a pass, turn a kind off and set a monitor's interval, deadline and action at the deadline.
// Part 9: with the setting `signals` on, a change that wakes a job is kept as a Signal (monitor-signals.ts), in the same tx, and
// each wait on a link it names is due at once (`dueSignalWaits`).
import { randomUUID } from 'node:crypto';
import { hostname } from 'node:os';
import type { Clock, ExecutorRegistry, UserStore } from '../domain/ports.ts';
import { issueMonitorOutcome, branchMonitorOutcome, pullRequestMonitorOutcome, type MonitoredIssue, type MonitoredBranch, type MonitoredPullRequest } from '../domain/monitors.ts';
import { deploymentMonitorOutcome, type MonitoredDeployment } from '../domain/deployment-monitors.ts';
import { signalMonitorOutcome } from '../domain/signal-monitors.ts';
import { pluginMonitorOutcome } from '../domain/plugin-monitors.ts';
import { monitorSignalOf, type MonitorWake } from '../domain/monitor-signals.ts';
import { TERMINAL_STATUSES, type Job } from '../domain/types.ts';
import { afterCheck, checkEndedNote, checksOutcome, commandOutcome, conditionKey, conditionOf, newCheck, recheckOutcome, refLabel, reviewOutcome, type CheckOutcome, type WaitCheck, type WaitCondition, type WaitedChecks, type WaitedReviews } from '../domain/wait-checks.ts';
import type { ChangeKind } from '../domain/monitor-changes.ts';
import { afterMonitorCheck, boundEnds, boundedCheck, effectiveMonitors, monitorKindOf, monitorsAt, type EffectiveMonitors, type MonitorSettings } from '../domain/monitor-settings.ts';
import { waitOnLabel } from '../domain/wait-on.ts';
import { endedBeforeWait, endedNote, NOT_FOUND, watchKey, type WatchedEnd, type WatchedRef } from '../domain/watched-items.ts';
import { recordEndWait } from './wait.ts';
import { dueSignalWaits } from './signals.ts';

/** How long a hopper holds a wait check it tests. */
export const LEASE_MS = 2 * 60_000;

/** The reads a check needs, as the job's source reads them; undefined, it cannot read now: the items of `refs` that ended; a pull request's checks (part 2); its reviews (part 3), undefined when the job's source reads no pull request and a throw when the read failed (issue #2210). */
export interface WaitReads {
  endedWatched(job: Job, refs: WatchedRef[]): Promise<WatchedEnd[] | undefined>;
  pullRequestChecks?(job: Job, repo: string, number: number): Promise<WaitedChecks | undefined>;
  pullRequestReviews?(job: Job, repo: string, number: number): Promise<WaitedReviews | undefined>;
  /** A pull request a wake-on-change monitor reads (issue #3175): its state, draft, merge conflicts, checks, last push and reviews. */
  monitoredPullRequest?(job: Job, repo: string, number: number): Promise<MonitoredPullRequest | undefined>;
  /** An issue a wake-on-change monitor reads (issue #3175 part 2): its state, labels, assignees, comments, title and body. */
  monitoredIssue?(job: Job, repo: string, number: number): Promise<MonitoredIssue | undefined>;
  /** A branch a wake-on-change monitor reads (issue #3175 part 3): its tip and the state of each check of it. */
  monitoredBranch?(job: Job, repo: string, branch: string): Promise<MonitoredBranch | undefined>;
  /** The deployments to an environment a wake-on-change monitor reads (issue #3175 part 4): the newest one and its newest status. */
  monitoredDeployment?(job: Job, repo: string, environment: string): Promise<MonitoredDeployment | undefined>;
  /** What a monitor plugin instance reads of a target (issue #3231 part 2): its answer, unchecked; undefined: no such instance runs. */
  monitorPlugin?(job: Job, monitor: string, target: string): Promise<unknown>;
}

export interface WaitCheckDeps {
  store: UserStore;
  clock: Clock;
  executors: ExecutorRegistry;
  stopping(): boolean;
  trigger(reason: string): void;
  ownCommandGraceMs: number;
  waitReads?: WaitReads;
  /** Makes a Signal's id (`sig_…`, part 9); absent, a random UUID. */
  idGen?: () => string;
}

export interface WaitChecks {
  /** One pass: each job on its own wait gets its check, and each check due is tested. A pass while one runs does nothing. */
  run(): Promise<void>;
}

const QUESTION_ENDS: Record<string, string> = { answered: 'was answered', closed: 'was closed', dismissed: 'was dismissed', expired: 'expired', lapsed: 'lapsed', cancelled: 'was cancelled' };

export function createWaitChecks(c: WaitCheckDeps, o: { owner?: string } = {}): WaitChecks {
  const { store } = c;
  const owner = o.owner ?? `${hostname()}/${process.pid}/${randomUUID().slice(0, 8)}`;
  let busy = false;
  const nowMs = () => c.clock.now().getTime();
  const iso = (ms: number) => new Date(ms).toISOString();

  /** The condition the hopper last woke the job for, read from its last `job.wait_ended`. */
  const wokenFor = (jobId: string): string | undefined => {
    const d = store.events.recent(1, ['job.wait_ended'], jobId)[0]?.data as { check?: unknown } | undefined;
    return typeof d?.check === 'string' ? d.check : undefined;
  };

  /** The monitor settings (issue #3175 part 7), read once a pass and only when a wait is a monitor's, so a change applies at the next pass. */
  let settings: MonitorSettings | undefined;
  const monitors = (cond: WaitCondition, job: Job): EffectiveMonitors => effectiveMonitors((settings ??= store.settings.getMonitorSettings()), monitorsAt(cond, job));

  /**
   * In a tx: the job's wait gets its check, unless it has one. A monitor's wait gets a new one when its kind was turned on or
   * off since its check was made (part 7). The job as it is now.
   */
  function ensureCheck(job: Job): Job {
    return store.tx(() => {
      const now = store.jobs.get(job.id);
      if (now?.status !== 'waiting_on' || !now.wait) return now ?? job;
      const plain = conditionOf(now), kind = monitorKindOf(plain);
      const off = kind !== undefined && !monitors(plain, now).kinds[kind].on;
      const had = now.wait.check;
      if (had && (kind === undefined || conditionKey(had.condition) === conditionKey(off ? conditionOf(now, true) : plain))) return now;
      return store.jobs.update(job.id, { wait: { ...now.wait, check: newCheck(now, nowMs(), wokenFor(job.id), off) } });
    });
  }

  /** The check's condition, else the time the job named, when it passed. */
  async function test(job: Job, check: WaitCheck): Promise<CheckOutcome> {
    const outcome = await testCondition(job, check);
    if (!outcome.met && monitorKindOf(check.condition) && boundEnds(check, monitors(check.condition, job), nowMs())) {
      return { met: true, note: `the monitor's deadline passed (${check.deadline}) with no change that wakes you; ${outcome.result}`, ...(outcome.mark ? { mark: outcome.mark } : {}) };
    }
    if (outcome.met || !check.wakeAt || nowMs() < Date.parse(check.wakeAt)) return outcome;
    return { met: true, note: `the time you named passed (${iso(nowMs())}); ${outcome.result}` };
  }

  /** A pull request (or an issue, a branch, an environment's deployments) a check reads (issue #2210): what `read` answers, else why not — the job's source reads none, or the read's error. Tried again at the next check. */
  async function readPull<T>(at: { repo: string; number: number } | { repo: string; branch: string } | { repo: string; environment: string }, read: () => Promise<T | undefined> | undefined, noun = 'pull request'): Promise<T | { met: false; result: string; broken: true }> {
    const what = 'branch' in at ? `${at.repo}@${at.branch}` : 'environment' in at ? `${at.repo}@${at.environment}` : `${at.repo}#${at.number}`;
    try {
      return (await read()) ?? { met: false, result: `the job's source reads no ${noun}, so the hopper cannot read ${what}`, broken: true };
    } catch (e) {
      return { met: false, result: `the hopper cannot read ${what} now: ${(e as Error).message}`, broken: true };
    }
  }

  async function testCondition(job: Job, check: WaitCheck): Promise<CheckOutcome> {
    const cond = check.condition;
    /** The changes of the kind that wake the job, as the settings give them now (part 8). */
    const wakeOn = (kind: ChangeKind): string[] => monitors(cond, job).changes[kind].wakeOn;
    switch (cond.kind) {
      case 'items_ended': {
        const ended = await c.waitReads?.endedWatched(job, cond.refs).catch(() => undefined);
        if (!ended) return { met: false, result: 'the hopper cannot read the items now', broken: true };
        const missing = ended.filter((e) => e.state === NOT_FOUND);
        if (missing.length) return { met: true, note: endedNote(missing) };
        // Issue #2219: what an outside wait's text names that ended before the wait began does not end it.
        const before = ended.filter((e) => endedBeforeWait(job, e));
        const stale = new Set(before.map((e) => watchKey(e.ref)));
        const refs = cond.refs.filter((r) => !stale.has(watchKey(r)));
        if (refs.length === 0) return { met: false, result: `ended before the wait began: ${before.map((e) => refLabel(e.ref)).join(', ')}` };
        const keys = new Set(ended.map((e) => `${e.ref.repo.toLowerCase()}#${e.ref.kind === 'issue' ? e.ref.number : e.ref.runId}`));
        const open = refs.filter((r) => !keys.has(`${r.repo.toLowerCase()}#${r.kind === 'issue' ? r.number : r.runId}`));
        return open.length === 0 ? { met: true, note: endedNote(ended.filter((e) => !stale.has(watchKey(e.ref)))) } : { met: false, result: `not ended yet: ${open.map(refLabel).join(', ')}` };
      }
      case 'job_ended': {
        const other = store.jobs.get(cond.jobId);
        if (!other) return { met: true, note: `job ${cond.jobId} is gone` };
        return TERMINAL_STATUSES.includes(other.status) ? { met: true, note: `job ${cond.jobId} ${other.status}` } : { met: false, result: `job ${cond.jobId} is ${other.status}` };
      }
      case 'question_settled': {
        const q = store.questions.get(cond.questionId);
        const ends = q ? QUESTION_ENDS[q.status] : 'is gone';
        return ends ? { met: true, note: `question ${cond.questionId} ${ends}` } : { met: false, result: `question ${cond.questionId} is open` };
      }
      case 'command_exited': {
        const executor = c.executors.get(job.spec.executor);
        const lost = executor?.paneLost ? await executor.paneLost(job).catch(() => null) : null;
        const runs = executor?.ownCommandRuns ? await executor.ownCommandRuns(job).catch(() => null) : null;
        return commandOutcome(job.wait!, { runs, lost }, nowMs(), c.ownCommandGraceMs);
      }
      case 'pr_checks_ended': {
        const pr = await readPull(cond, () => c.waitReads?.pullRequestChecks?.(job, cond.repo, cond.number));
        return 'result' in pr ? pr : checksOutcome(pr, nowMs());
      }
      case 'pr_review_ended': {
        const pr = await readPull(cond, () => c.waitReads?.pullRequestReviews?.(job, cond.repo, cond.number));
        return 'result' in pr ? pr : reviewOutcome(pr, Date.parse(job.wait!.since));
      }
      case 'pr_changed': {
        const pr = await readPull(cond, () => c.waitReads?.monitoredPullRequest?.(job, cond.repo, cond.number));
        return 'result' in pr ? pr : pullRequestMonitorOutcome(pr, check.monitor, Date.parse(job.wait!.since), nowMs(), wakeOn('pull_request'));
      }
      case 'issue_changed': {
        const issue = await readPull(cond, () => c.waitReads?.monitoredIssue?.(job, cond.repo, cond.number), 'issue');
        return 'result' in issue ? issue : issueMonitorOutcome(issue, check.monitor, Date.parse(job.wait!.since), nowMs(), wakeOn('issue'));
      }
      case 'branch_changed': {
        const pipe = await readPull(cond, () => c.waitReads?.monitoredBranch?.(job, cond.repo, cond.branch), 'branch');
        return 'result' in pipe ? pipe : branchMonitorOutcome(pipe, check.monitor, nowMs(), wakeOn('branch'));
      }
      case 'deployment_changed': {
        const read = await readPull(cond, () => c.waitReads?.monitoredDeployment?.(job, cond.repo, cond.environment), 'deployment');
        return 'result' in read ? read : deploymentMonitorOutcome(read, check.monitor, nowMs(), wakeOn('deployment'));
      }
      case 'signal_received':
        return signalMonitorOutcome(store.signals.list({ link: cond.link, limit: 1 })[0], cond.link, check.monitor, Date.parse(job.wait!.since), nowMs());
      case 'plugin_changed': {
        const cannot = (why: string): CheckOutcome => ({ met: false, result: `the hopper cannot read ${cond.target} through monitor ${cond.monitor} now: ${why}`, broken: true });
        try {
          const answer = await c.waitReads?.monitorPlugin?.(job, cond.monitor, cond.target);
          return answer === undefined ? cannot(`no monitor ${cond.monitor} runs`) : pluginMonitorOutcome(cond.monitor, cond.target, answer, check.monitor, nowMs());
        } catch (e) {
          return cannot((e as Error).message);
        }
      }
      case 'time_passed':
        return nowMs() >= Date.parse(cond.at) ? { met: true, note: `the time you named passed (${iso(nowMs())})` } : { met: false, result: `it waits until ${cond.at}` };
      case 'recheck':
        return recheckOutcome(cond, job.wait!, nowMs());
      case 'none':
        return { met: false, result: `the hopper has no check for ${job.wait?.on ? waitOnLabel(job.wait.on) : 'this wait'}` };
    }
  }

  /** In a tx, while this hopper holds the lease and the job is on the same wait: what `outcome` makes of the check. True when it woke the job. */
  function settle(job: Job, check: WaitCheck, outcome: CheckOutcome): boolean {
    return store.tx(() => {
      const now = store.jobs.get(job.id);
      if (now?.status !== 'waiting_on' || now.wait?.since !== job.wait?.since || !store.waitCheckLeases.holds(job.id, owner)) return false;
      if (outcome.met && !check.repeat) {
        const key = `${conditionKey(check.condition)}${outcome.mark ? `@${outcome.mark.fingerprint}` : ''}`;
        recordEndWait(c, job.id, outcome.note, 'hopper', (w) => outcome.told ?? checkEndedNote(w, outcome.note), { check: key });
        if (outcome.keys && outcome.mark) keepSignal(now, check.condition, { note: outcome.note, keys: outcome.keys, fingerprint: outcome.mark.fingerprint });
        return true;
      }
      const result = outcome.met ? `${outcome.note} before this wait began; the hopper woke the job for it once` : outcome.result;
      const broken = !outcome.met && outcome.broken === true;
      const next = monitorKindOf(check.condition) ? afterMonitorCheck(check, result, nowMs(), broken, monitors(check.condition, job)) : afterCheck(check, result, nowMs(), outcome.met, broken);
      store.jobs.update(job.id, { wait: { ...now.wait!, check: outcome.mark ? { ...next.check, monitor: outcome.mark } : next.check } });
      if (next.overdue) store.events.append({ type: 'job.wait_overdue', jobId: job.id, data: { deadline: check.deadline, result } });
      return false;
    });
  }

  /** Part 9: the Signal of a change that woke `job`, when its settings say so; kept once per state, then the waits on it due. */
  function keepSignal(job: Job, cond: WaitCondition, wake: MonitorWake): void {
    const draft = monitors(cond, job).signals.on ? monitorSignalOf(cond, wake, job.priority) : undefined;
    if (!draft) return;
    const { signal, replayed } = store.signals.record(draft, `sig_${c.idGen?.() ?? randomUUID()}`, iso(nowMs()));
    if (!replayed) dueSignalWaits(c, signal);
  }

  async function checkOne(job: Job): Promise<boolean> {
    const kept = job.wait?.check;
    if (!kept || Date.parse(kept.nextCheckAt) > nowMs()) return false;
    // A monitor's deadline is the one its settings give now (part 7).
    const check = monitorKindOf(kept.condition) ? boundedCheck(kept, Date.parse(job.wait!.since), monitors(kept.condition, job).deadlineMs.ms) : kept;
    if (!store.waitCheckLeases.claim(job.id, job.wait!.since, owner, LEASE_MS)) return false;
    try {
      const outcome = await test(job, check);
      return !c.stopping() && settle(job, check, outcome);
    } finally {
      if (!c.stopping()) store.waitCheckLeases.release(job.id, owner);
    }
  }

  return {
    async run() {
      if (busy || c.stopping()) return;
      busy = true;
      settings = undefined;
      let woke = false;
      try {
        for (const listed of store.jobs.list({ status: ['waiting_on'] })) {
          if (c.stopping()) break;
          try {
            const job = ensureCheck(listed);
            if (job.status === 'waiting_on' && (await checkOne(job))) woke = true;
          } catch (e) {
            console.error(`hopper: the wait check of job ${listed.id} failed, tried again at the next pass`, e);
          }
        }
      } finally {
        busy = false;
      }
      if (woke) c.trigger('job.wait_ended');
    },
  };
}
