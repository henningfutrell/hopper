// The conductors' turns (issue #3177, design.md "Conductors"). Every check, on the host that holds its lease, the service
// looks at each conductor: it ends the last turn when its job ended — its report kept in the trail, in the transaction that
// records the end —, then asks `nextWake` what to do now: nothing (it stays parked), a quiet heartbeat (recorded, and no job
// starts), or a turn. A turn is a look-only direct query, accepted at once, whose brief names the conductor's goal and the
// changes since its last turn. Between turns nothing of a conductor is at work: no lane, no pane, no agent session. Where a
// conductor stands is on its record, so a stop loses nothing: the next check, on any host, ends what the last one started.
import { randomUUID } from 'node:crypto';
import type { DirectJobs } from '../direct-jobs/index.ts';
import { soleLease, type SweepLease } from '../domain/leases.ts';
import type { Clock } from '../domain/ports.ts';
import { CONDUCTOR_TURN_LABEL, conductorBrief, nextWake, REPORT_CHARS, type ChangeSeen, type Conductor, type ConductorTrigger } from '../domain/conductors.ts';
import type { EventType } from '../domain/event-types.ts';
import { resultText } from '../domain/room-watcher-run.ts';
import type { UserStore } from '../domain/store.ts';
import { TERMINAL_STATUSES, type Job } from '../domain/types.ts';

/** How often the service looks. */
export const CONDUCTOR_RUNS_EVERY_MS = 30_000;
/** A turn's priority: a standing role's look goes before the work it watches. */
export const CONDUCTOR_TURN_PRIORITY = 80;
/** How many earlier turns' jobs are known as a conductor's own, and how many of its reports a brief lists. */
const OWN_TURNS = 50;
const BRIEF_REPORTS = 5;

export interface ConductorRunsOptions {
  store: UserStore;
  directJobs: () => Pick<DirectJobs, 'ask'>;
  clock: Clock;
  logger: { warn(line: string): void };
  everyMs: number;
  lease?: SweepLease;
  /** A minute, in milliseconds (default 60 000): a test's is shorter. */
  minuteMs?: number;
  /** A line before the brief: a test's scripted op. */
  lead?: (c: Conductor) => string;
}

export interface ConductorRuns { start(): void; stop(): Promise<void>; check(): Promise<void> }

export function createConductorRuns(o: ConductorRunsOptions): ConductorRuns {
  const { store } = o;
  let timer: ReturnType<typeof setInterval> | undefined;
  let checking: Promise<void> | undefined;
  const byWho = (c: Conductor): string => `conductor ${c.name}`;

  /** End `c`'s last turn, now that its job ended or is gone: its report kept, in one transaction with the end. */
  function end(c: Conductor, job: Job | undefined): Conductor {
    const turn = c.lastTurn!;
    const next: Conductor = { ...c, lastTurn: { ...turn, endedAt: o.clock.now().toISOString() } };
    store.conductors.keep(next);
    const finished = job?.status === 'finished';
    const report = finished ? resultText(job.result).trim().slice(0, REPORT_CHARS) : '';
    store.events.append({ type: 'conductor.turn_ended', jobId: turn.jobId, data: {
      conductorId: c.id, outcome: finished ? 'finished' : 'failed', ...(report ? { report } : {}), ...(finished ? {} : { error: job ? (job.error ?? job.status).slice(0, 300) : 'its job is gone' }),
    } });
    return next;
  }

  /** Start a turn of `c`: its look-only job, accepted at once, and the start on the trail, in one transaction. */
  function begin(c: Conductor, turn: { trigger: ConductorTrigger; event?: string; changes: ChangeSeen[] }, reports: { at: string; report: string }[]): void {
    const now = o.clock.now().toISOString();
    const question = conductorBrief({ conductor: c, ...turn, reports, at: now, ...(o.lead ? { lead: o.lead(c) } : {}) });
    const asked = o.directJobs().ask({
      requestId: `conductor-${c.id}-${randomUUID()}`, question, labels: [CONDUCTOR_TURN_LABEL], priority: CONDUCTOR_TURN_PRIORITY,
      ...(c.harness ? { executor: c.harness } : {}), ...(c.model ? { routingPolicy: { prefer: { frontier: c.model, efficient: c.model } } } : {}),
    }, { person: byWho(c), via: 'api' });
    const job = 'conflict' in asked ? undefined : asked.job;
    if (!job) return;
    if (job.accepted === false) {
      store.jobs.update(job.id, { accepted: true });
      store.events.append({ type: 'job.accepted', jobId: job.id, data: { by: 'conductor' } });
    }
    const { wakeAsked: _w, ...rest } = c;
    store.conductors.keep({ ...rest, lastTurn: { jobId: job.id, trigger: turn.trigger, startedAt: now } });
    store.events.append({ type: 'conductor.turn_started', jobId: job.id, data: { conductorId: c.id, trigger: turn.trigger, ...(turn.event ? { event: turn.event } : {}), changes: turn.changes.length } });
  }

  function look(id: string): void {
    store.tx(() => {
      let c = store.conductors.get(id);
      if (!c) return;
      if (c.lastTurn && !c.lastTurn.endedAt) {
        const job = store.jobs.get(c.lastTurn.jobId);
        if (!job || TERMINAL_STATUSES.includes(job.status)) c = end(c, job);
      }
      if (!c.enabled) return;
      const trail = store.events.recent(OWN_TURNS * 2, ['conductor.turn_started', 'conductor.turn_ended']).filter((e) => e.data.conductorId === c!.id);
      const ownJobs = new Set(trail.flatMap((e) => e.jobId ?? []));
      const since = [c.lastTurn?.startedAt, c.enabledAt ?? c.createdAt].filter((s): s is string => !!s).sort().at(-1)!;
      const events = c.wakeOn.length ? store.events.between(c.wakeOn as EventType[], since).map((e) => ({ type: e.type, at: e.at, ...(e.jobId ? { jobId: e.jobId } : {}) })) : [];
      const wake = nextWake({ conductor: c, events, ownJobs, now: o.clock.now(), ...(o.minuteMs !== undefined ? { minuteMs: o.minuteMs } : {}) });
      if (!wake) return;
      if (wake.kind === 'quiet') {
        store.conductors.keep({ ...c, lastHeartbeatAt: o.clock.now().toISOString() });
        store.events.append({ type: 'conductor.heartbeat', data: { conductorId: c.id } });
        return;
      }
      const reports = trail.filter((e) => e.type === 'conductor.turn_ended' && typeof e.data.report === 'string').slice(0, BRIEF_REPORTS).map((e) => ({ at: e.at, report: e.data.report as string }));
      begin(c, wake, reports);
    });
  }

  async function pass(): Promise<void> {
    for (const c of store.conductors.list()) {
      try { look(c.id); } catch (e) { o.logger.warn(`hopper: conductor ${c.name}'s check failed: ${(e as Error).message}`); }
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
