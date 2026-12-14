// The conductors' turns (issue #3177, design.md "Conductors"). Every check, on the host that holds its lease, the service
// looks at each conductor: it ends the last turn when its job ended — its report kept in the trail, in the transaction that
// records the end —, then asks `nextWake` what to do now: nothing (it stays parked), a quiet heartbeat (recorded, and no job
// starts), or a turn. A turn is a look-only direct query, accepted at once, whose brief names the conductor's goal and the
// changes since its last turn. Between turns nothing of a conductor is at work: no lane, no pane, no agent session. Where a
// conductor stands is on its record, so a stop loses nothing: the next check, on any host, ends what the last one started.
// Part 3, delegated workers: a turn that ends finished may ask for worker jobs on HOPPER_DELEGATE lines (`delegationsOf`). Each
// is an ordinary direct job, through the queue gate as any job (the conductor never accepts it), stamped as made by the turn's
// job (`stampAsChild`). The conductor keeps its workers on its record; each check settles a worker whose job ended, or marks one
// overdue past its wait, and either wakes its next turn (`trigger: workers`), whose brief has their results. Part 4: each check
// also reads the Signals about the links it watches (`wakeOnSignals`), newest first, and those received since its last turn,
// that none of its own jobs made, are changes for it (`signalChanges`). Part 5: at most every `monitorEveryMinutes`, before it
// looks, the service reads each object the conductor watches (`wakeOnMonitors`) with the user's own GitHub connection, outside
// the transaction, and keeps on the record each object's mark and each meaningful change (`monitorRead`) until a turn takes it.
// Part 6: a turn's brief tells it the entries of its conductor's own memory store, and a finished turn learns into it (memory.ts).
// Each turn is one `supporting` agent-call record of its job (issue #3319, caller `conductor:<id>`): started with the turn,
// completed with its end — on any host, after a restart too.
import { randomUUID } from 'node:crypto';
import { jobCallScope, runDone, type AgentCalls } from '../domain/agent-calls.ts';
import { runRoutingPolicy } from '../domain/agent-routes.ts';
import type { DirectJobs } from '../direct-jobs/index.ts';
import { soleLease, type SweepLease } from '../domain/leases.ts';
import type { Clock } from '../domain/ports.ts';
import { CONDUCTOR_TURN_LABEL, CONDUCTOR_WORKER_LABEL, conductorBrief, delegationsOf, nextWake, REPORT_CHARS, WORKER_RESULT_CHARS, type ChangeSeen, type Conductor, type ConductorTrigger, type ConductorWorker, type WorkerAsk } from '../domain/conductors.ts';
import { signalChanges, signalReads } from '../domain/conductor-signals.ts';
import { MAX_PENDING_MONITOR_CHANGES, monitorKey, monitorRead, monitorsDue, parseMonitor, readMonitor } from '../domain/conductor-monitors.ts';
import type { MonitorMark, MonitorReads } from '../domain/monitors.ts';
import type { EventType } from '../domain/event-types.ts';
import { resultText } from '../domain/room-watcher-run.ts';
import { learnConductorMemory, offerConductorMemory } from './memory.ts';
import type { UserStore } from '../domain/store.ts';
import { TERMINAL_STATUSES, type Job } from '../domain/types.ts';

/** How often the service looks. */
export const CONDUCTOR_RUNS_EVERY_MS = 30_000;
/** A turn's priority: a standing role's look goes before the work it watches. */
export const CONDUCTOR_TURN_PRIORITY = 80;
/** How many earlier turns' jobs are known as a conductor's own, and how many of its reports a brief lists. */
const OWN_TURNS = 50;
const BRIEF_REPORTS = 5;
/** How many of the newest Signals a check reads for each watched link. */
const SIGNAL_READ = 50;
const HOUR_MINUTES = 60;

export interface ConductorRunsOptions {
  store: UserStore;
  directJobs: () => Pick<DirectJobs, 'ask' | 'submit'>;
  clock: Clock;
  logger: { warn(line: string): void };
  everyMs: number;
  lease?: SweepLease;
  /** A minute, in milliseconds (default 60 000): a test's is shorter. */
  minuteMs?: number;
  /** A line before the brief: a test's scripted op. */
  lead?: (c: Conductor) => string;
  /** Part 5: how the objects a conductor watches are read, with the user's own connection; absent: they are not read. */
  reads?: () => MonitorReads | undefined;
  /** The recorded agent-call API (issue #3319): each turn's record. Absent: turns are not recorded. */
  calls?: AgentCalls;
}

/** The subsystem of a conductor turn's agent-call record. */
export const conductorCaller = (c: Pick<Conductor, 'id'>): string => `conductor:${c.id}`;

export interface ConductorRuns { start(): void; stop(): Promise<void>; check(): Promise<void> }

export function createConductorRuns(o: ConductorRunsOptions): ConductorRuns {
  const { store } = o;
  let timer: ReturnType<typeof setInterval> | undefined;
  let checking: Promise<void> | undefined;
  const byWho = (c: Conductor): string => `conductor ${c.name}`;

  /** End `c`'s last turn, now that its job ended or is gone: its report kept, and the workers it asked for delegated, in one transaction with the end. */
  function end(c: Conductor, job: Job | undefined): Conductor {
    const turn = c.lastTurn!;
    const finished = job?.status === 'finished';
    const asked = finished ? delegationsOf(resultText(job.result), c) : { asks: [], refused: [], report: '' };
    // Its memory lines are for its store (part 6), not for its trail.
    const report = asked.report.split('\n').filter((l) => !/^\s*HOPPER_MEMORY/.test(l)).join('\n').trim().slice(0, REPORT_CHARS);
    const workers = finished ? asked.asks.flatMap((a) => delegate(c, job, a) ?? []) : [];
    // Part 6: what it learned goes to its own memory store only.
    if (finished) learnConductorMemory(store, c, job, resultText(job.result), o.clock.now().toISOString(), randomUUID);
    const next: Conductor = { ...c, lastTurn: { ...turn, endedAt: o.clock.now().toISOString() }, ...(workers.length ? { workers: [...(c.workers ?? []), ...workers] } : {}) };
    store.conductors.keep(next);
    store.events.append({ type: 'conductor.turn_ended', jobId: turn.jobId, data: {
      conductorId: c.id, outcome: finished ? 'finished' : 'failed', ...(report ? { report } : {}), ...(finished ? {} : { error: job ? (job.error ?? job.status).slice(0, 300) : 'its job is gone' }),
      ...(workers.length ? { delegated: workers.length } : {}), ...(asked.refused.length ? { refused: asked.refused } : {}),
    } });
    return next;
  }

  /** The worker `turn` asked for: an ordinary direct job, never accepted here, stamped as the turn's child. */
  function delegate(c: Conductor, turn: Job, ask: WorkerAsk): ConductorWorker | undefined {
    const brief = `${ask.brief}\n\n(Asked by the hopper's standing conductor "${c.name}", role: ${c.role}, on its turn ${turn.id}. Its goal: ${c.goal.replace(/\s+/g, ' ')})`;
    const made = o.directJobs().submit({ title: ask.title, brief, labels: [CONDUCTOR_WORKER_LABEL], authorizations: [], ...(ask.repo ? { repo: ask.repo } : {}),
      // Its harness and model are the conductor's, as its turns' are (absent: the routing's).
      ...(c.harness ? { executor: c.harness } : {}), ...(c.model ? { routingPolicy: { prefer: { frontier: c.model, efficient: c.model } } } : {}) }, { person: byWho(c), via: 'api' });
    if (!made.job) return undefined;
    store.jobs.stampAsChild(made.job.id, turn);
    const now = o.clock.now();
    const waitUntil = new Date(now.getTime() + (c.workerWaitHours ?? 24) * HOUR_MINUTES * (o.minuteMs ?? 60_000)).toISOString();
    store.events.append({ type: 'conductor.delegated', jobId: made.job.id, data: { conductorId: c.id, title: ask.title, turnJobId: turn.id, waitUntil, ...(ask.repo ? { repo: ask.repo } : {}) } });
    return { jobId: made.job.id, title: ask.title, turnJobId: turn.id, startedAt: now.toISOString(), waitUntil, ...(ask.repo ? { repo: ask.repo } : {}) };
  }

  /** `c` with each worker whose job ended settled, and each past its wait marked overdue, once; the record kept when one changed. */
  function settle(c: Conductor): Conductor {
    const now = o.clock.now();
    let changed = false;
    const workers = (c.workers ?? []).map((w): ConductorWorker => {
      if (w.endedAt) return w;
      const job = store.jobs.get(w.jobId);
      if (!job || TERMINAL_STATUSES.includes(job.status)) {
        changed = true;
        const outcome = job?.status === 'finished' ? 'finished' : job?.status === 'cancelled' ? 'cancelled' : 'failed';
        const result = (outcome === 'finished' ? resultText(job!.result) : job ? (job.error ?? job.status) : 'its job is gone').trim().slice(0, WORKER_RESULT_CHARS);
        store.events.append({ type: 'conductor.worker_ended', jobId: w.jobId, data: { conductorId: c.id, title: w.title, outcome } });
        // A worker that ended is news again, also after a turn told of it overdue.
        const { reportedAt: _r, ...rest } = w;
        return { ...rest, endedAt: now.toISOString(), outcome, ...(result ? { result } : {}) };
      }
      if (w.overdueAt || now.getTime() < Date.parse(w.waitUntil)) return w;
      changed = true;
      store.events.append({ type: 'conductor.worker_overdue', jobId: w.jobId, data: { conductorId: c.id, title: w.title, waitUntil: w.waitUntil } });
      return { ...w, overdueAt: now.toISOString() };
    });
    if (!changed) return c;
    const next = { ...c, workers };
    store.conductors.keep(next);
    return next;
  }

  /** Start a turn of `c`: its look-only job, accepted at once, and the start on the trail, in one transaction. */
  function begin(c: Conductor, turn: { trigger: ConductorTrigger; event?: string; changes: ChangeSeen[] }, reports: { at: string; report: string }[]): void {
    const now = o.clock.now().toISOString();
    const memory = offerConductorMemory(store, c, o.clock.now());
    const question = conductorBrief({ conductor: c, ...turn, reports, at: now, ...(o.lead ? { lead: o.lead(c) } : {}), ...(memory ? { memory: memory.text } : {}) });
    // The agent routes pick its model and effort (issue #3329 part 3): `conductor:<id>`, else `conductor:*`; the conductor's own model fills an open one.
    const picked = o.calls?.pick({ subsystem: conductorCaller(c), tier: 'strong', own: { model: c.model } });
    const model = picked ? picked.agent.model : c.model, effort = picked?.agent.effort;
    const asked = o.directJobs().ask({
      requestId: `conductor-${c.id}-${randomUUID()}`, question, labels: [CONDUCTOR_TURN_LABEL], priority: CONDUCTOR_TURN_PRIORITY,
      ...(c.harness ? { executor: c.harness } : {}), ...runRoutingPolicy(model, effort),
    }, { person: byWho(c), via: 'api' });
    const job = 'conflict' in asked ? undefined : asked.job;
    if (!job) return;
    memory?.record(job.id);
    if (job.accepted === false) {
      store.jobs.update(job.id, { accepted: true });
      store.events.append({ type: 'job.accepted', jobId: job.id, data: { by: 'conductor' } });
    }
    o.calls?.begin({
      class: 'supporting', caller: { subsystem: conductorCaller(c), actor: { kind: 'hopper' } }, scope: jobCallScope(job),
      callee: { ...(c.harness ? { harness: c.harness } : {}), ...(model ? { requestedModel: model } : {}), ...(effort ? { effort } : {}) },
      ...(picked ? { route: picked.use } : {}),
    });
    // The changes of what it watches go with the turn: a turn takes them all, as it takes every change since the last one.
    const { wakeAsked: _w, workers, monitorChanges: _m, ...rest } = c;
    // The brief told it of each worker: the ended ones leave the record (the trail keeps them); one at work stays, told.
    const kept = (workers ?? []).filter((w) => !w.endedAt).map((w) => (w.overdueAt && !w.reportedAt ? { ...w, reportedAt: now } : w));
    store.conductors.keep({ ...rest, ...(kept.length ? { workers: kept } : {}), lastTurn: { jobId: job.id, trigger: turn.trigger, startedAt: now } });
    store.events.append({ type: 'conductor.turn_started', jobId: job.id, data: { conductorId: c.id, trigger: turn.trigger, ...(turn.event ? { event: turn.event } : {}), changes: turn.changes.length } });
  }

  /** Looks at conductor `id`; answers the turn it ended, if it ended one, for its record. */
  function look(id: string): { c: Conductor; jobId: string; job: Job | undefined } | undefined {
    let ended: { c: Conductor; jobId: string; job: Job | undefined } | undefined;
    store.tx(() => {
      let c = store.conductors.get(id);
      if (!c) return;
      if (c.lastTurn && !c.lastTurn.endedAt) {
        const job = store.jobs.get(c.lastTurn.jobId);
        if (!job || TERMINAL_STATUSES.includes(job.status)) {
          const jobId = c.lastTurn.jobId;
          c = end(c, job);
          ended = { c, jobId, job };
        }
      }
      c = settle(c);
      if (!c.enabled) return;
      const trail = store.events.recent(OWN_TURNS * 2, ['conductor.turn_started', 'conductor.turn_ended', 'conductor.delegated']).filter((e) => e.data.conductorId === c!.id);
      // Its turns' and its workers' jobs: their events are no change for it.
      const ownJobs = new Set([...trail.flatMap((e) => e.jobId ?? []), ...(c.workers ?? []).map((w) => w.jobId)]);
      const since = [c.lastTurn?.startedAt, c.enabledAt ?? c.createdAt].filter((s): s is string => !!s).sort().at(-1)!;
      const events = c.wakeOn.length ? store.events.between(c.wakeOn as EventType[], since).map((e) => ({ type: e.type, at: e.at, ...(e.jobId ? { jobId: e.jobId } : {}) })) : [];
      const watch = c.wakeOnSignals ?? [];
      const signals = [...new Map(signalReads(watch).flatMap((q) => store.signals.list({ ...q, limit: SIGNAL_READ })).map((s) => [s.id, s])).values()];
      const changes = [...events, ...signalChanges({ signals, watch, since, ownJobs }), ...(c.monitorChanges ?? [])].sort((x, y) => x.at.localeCompare(y.at));
      const wake = nextWake({ conductor: c, events: changes, ownJobs, now: o.clock.now(), ...(o.minuteMs !== undefined ? { minuteMs: o.minuteMs } : {}) });
      if (!wake) return;
      if (wake.kind === 'quiet') {
        store.conductors.keep({ ...c, lastHeartbeatAt: o.clock.now().toISOString() });
        store.events.append({ type: 'conductor.heartbeat', data: { conductorId: c.id } });
        return;
      }
      const reports = trail.filter((e) => e.type === 'conductor.turn_ended' && typeof e.data.report === 'string').slice(0, BRIEF_REPORTS).map((e) => ({ at: e.at, report: e.data.report as string }));
      begin(c, wake, reports);
    });
    return ended;
  }

  /** Read each object `c` watches when they are due, and keep each one's mark, each meaningful change and each problem on its record. */
  async function readMonitors(c: Conductor): Promise<void> {
    const reads = o.reads?.();
    const now = o.clock.now();
    if (!c.enabled || !reads || !(c.wakeOnMonitors ?? []).length || !monitorsDue(c.monitorsReadAt, c.monitorEveryMinutes, now, o.minuteMs)) return;
    const monitors = (c.wakeOnMonitors ?? []).flatMap((w) => parseMonitor(w) ?? []);
    const read = await Promise.all(monitors.map(async (m) => {
      try { return { m, ...monitorRead(m, await readMonitor(reads, m), c.monitorMarks?.[monitorKey(m)], now) }; } catch (e) { return { m, problem: (e as Error).message }; }
    }));
    store.tx(() => {
      const k = store.conductors.get(c.id);
      if (!k) return;
      const marks: Record<string, MonitorMark> = {}, problems: Record<string, string> = {};
      const changes = [...(k.monitorChanges ?? [])];
      for (const r of read) {
        const key = monitorKey(r.m);
        const mark = r.mark ?? k.monitorMarks?.[key];
        if (mark) marks[key] = mark;
        if (r.change) changes.push({ type: 'monitor', at: now.toISOString(), monitor: r.change });
        if (!r.problem) continue;
        problems[key] = r.problem;
        if (k.monitorProblems?.[key] !== r.problem) o.logger.warn(`hopper: conductor ${k.name} cannot read ${key}: ${r.problem}`);
      }
      const { monitorChanges: _c, monitorProblems: _p, ...rest } = k;
      const kept = changes.slice(-MAX_PENDING_MONITOR_CHANGES);
      store.conductors.keep({ ...rest, monitorMarks: marks, monitorsReadAt: now.toISOString(), ...(kept.length ? { monitorChanges: kept } : {}), ...(Object.keys(problems).length ? { monitorProblems: problems } : {}) });
    });
  }

  async function pass(): Promise<void> {
    for (const c of store.conductors.list()) {
      try { await readMonitors(c); } catch (e) { o.logger.warn(`hopper: conductor ${c.name}'s read of what it watches failed: ${(e as Error).message}`); }
      let ended: ReturnType<typeof look>;
      try { ended = look(c.id); } catch (e) { o.logger.warn(`hopper: conductor ${c.name}'s check failed: ${(e as Error).message}`); }
      if (ended) await o.calls?.end({ jobId: ended.jobId, subsystem: conductorCaller(ended.c) }, runDone(ended.job));
    }
  }

  const lease = o.lease ?? soleLease();
  const check = (): Promise<void> => {
    if (!checking && !lease.hold().held) return Promise.resolve();
    checking ??= pass().finally(() => { checking = undefined; });
    return checking;
  };

  return {
    start() {
      if (timer) return;
      timer = setInterval(() => { void check(); }, o.everyMs);
      void check();
    },
    async stop() {
      if (timer) clearInterval(timer);
      timer = undefined;
      await checking;
    },
    check,
  };
}
