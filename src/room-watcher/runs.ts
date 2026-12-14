// The waiting room watcher's runs (issue #3026 part 2, design.md "The waiting room watcher: its runs"). Every check, on the
// host that holds its lease, the service ends the last run when its job ended — the acts its result names are judged and
// kept as any run's (`recordWatcherRun`), in the transaction that records the end — and starts a new one when an event since
// the last start or the sweep says so (`nextRun`). A run is a look-only direct query whose job the watcher's brief tells
// what to garden; it is accepted at once (`job.accepted { by: watcher }`), so it never waits in the room it gardens. No run
// holds a lane or a session while it waits: between runs nothing of the watcher is at work. The trail of runs is two events
// on the run's job, `waiting_room.watcher_run_started` and `…_run_ended`, so a stop loses nothing: the next check, on any
// host, ends what the last one started. Each run is one `supporting` agent-call record of its job (issue #3319, caller
// `room-watcher`): started with the run, completed with its end — on any host, after a restart too.
import { randomUUID } from 'node:crypto';
import { jobCallScope, runDone, type AgentCalls } from '../domain/agent-calls.ts';
import { runRoutingPolicy } from '../domain/agent-routes.ts';
import type { DirectJobs } from '../direct-jobs/index.ts';
import { soleLease, type SweepLease } from '../domain/leases.ts';
import type { Clock } from '../domain/ports.ts';
import { DEFAULT_ROOM_WATCHER, gardens, type RoomWatcherSettings, type WatcherTrigger } from '../domain/room-watcher.ts';
import { nextRun, parseWatcherActs, RUN_ENDED, RUN_STARTED, WATCHER_RUN_LABEL, WATCHER_TRIGGER_EVENTS, watcherBrief, type AtWork, type WatcherRunMark } from '../domain/room-watcher-run.ts';
import type { UserStore } from '../domain/store.ts';
import { TERMINAL_STATUSES, type DomainEvent, type Job } from '../domain/types.ts';
import type { RoomEntry } from '../domain/waiting-room.ts';
import { relatedJobsOf, type RelatedJobs } from '../domain/signals.ts';
import type { Engine } from '../engine/index.ts';
import { WATCHER_BY } from '../engine/room-watcher.ts';

/** How often the service looks: the triggers it reads are those since the last run, so a check is cheap. */
export const WATCHER_RUNS_EVERY_MS = 30_000;
/** A run's priority: a garden tended late is no use, so it goes before the work it orders. */
export const WATCHER_RUN_PRIORITY = 90;
/** How many earlier runs' jobs are known as the watcher's own, so their events start no run. */
const OWN_RUNS = 20;
const STARTED = RUN_STARTED, ENDED = RUN_ENDED;
const AT_WORK: Job['status'][] = ['claimed', 'running', 'waiting_answer', 'waiting_on', 'operator_led'];

export interface WatcherRunsOptions {
  store: UserStore;
  engine: () => Pick<Engine, 'waitingRoomView' | 'recordWatcherRun'>;
  directJobs: () => Pick<DirectJobs, 'ask'>;
  clock: Clock;
  logger: { warn(line: string): void };
  everyMs: number;
  lease?: SweepLease;
  /** The least time between two starts (default MIN_RUN_GAP_MS). */
  minGapMs?: number;
/** A line before the brief: a test's scripted op, from the room the run gardens. */
  lead?: (room: readonly RoomEntry[]) => string;
  /** The recorded agent-call API (issue #3319): each run's record. Absent: runs are not recorded. */
  calls?: AgentCalls;
}

/** The subsystem of a watcher run's agent-call record. */
export const WATCHER_CALLER = 'room-watcher';

export interface WatcherRuns { start(): void; stop(): Promise<void>; check(): Promise<void> }

const startOf = (e: DomainEvent): { trigger: WatcherTrigger; event?: string } => ({ trigger: e.data.trigger as WatcherTrigger, ...(typeof e.data.event === 'string' ? { event: e.data.event } : {}) });

export function createWatcherRuns(o: WatcherRunsOptions): WatcherRuns {
  const { store } = o;
  let timer: ReturnType<typeof setInterval> | undefined;
  let checking: Promise<void> | undefined;

  /** End the run `started` began, now that its job ended or is gone: its acts kept, in one transaction with its end. */
  function end(started: DomainEvent, job: Job | undefined): void {
    const jobId = started.jobId!;
    store.tx(() => {
      if (store.events.recent(1, [ENDED], jobId).length) return;
      if (job?.status !== 'finished') {
        store.events.append({ type: ENDED, jobId, data: { outcome: 'failed', acts: 0, dropped: 0, error: job ? (job.error ?? job.status).slice(0, 300) : 'its job is gone' } });
        return;
      }
      const read = parseWatcherActs(job.result);
      const kept = read.acts.length ? o.engine().recordWatcherRun({ ...startOf(started), jobId, acts: read.acts }, WATCHER_BY) : [];
      // Its answer read from no agent session (issue #3328): why, for the room log.
      const unread = (job.result as { answerUnread?: unknown } | undefined)?.answerUnread;
      store.events.append({ type: ENDED, jobId, data: { outcome: read.found ? 'recorded' : 'unread', acts: kept.length, dropped: read.dropped, ...(typeof unread === 'string' ? { error: unread.slice(0, 300) } : {}) } });
    });
  }

  /** The jobs among `jobIds` whose Signals share an entity link (issue #3164 part 2), in that order. */
  function relatedOf(jobIds: readonly string[]): RelatedJobs[] {
    const keys = new Set(jobIds.flatMap((id) => store.jobs.get(id)?.source?.key ?? []));
    return relatedJobsOf([...keys].flatMap((k) => store.signals.byKey(k) ?? []), jobIds);
  }

  /** Start a run: its look-only job, accepted at once, and the start on the trail, in one transaction. */
  function begin(s: RoomWatcherSettings, room: RoomEntry[], run: { trigger: WatcherTrigger; event?: string }): void {
    const atWork: AtWork[] = store.jobs.list({ status: AT_WORK }).filter((j) => !j.source?.labels?.includes(WATCHER_RUN_LABEL))
      .map((j) => ({ jobId: j.id, status: j.status, ...(j.source?.title ? { title: j.source.title } : {}), ...(j.source?.repo ? { repo: j.source.repo } : {}), ...(j.source?.number !== undefined ? { number: j.source.number } : {}), ...(j.source?.labels ? { labels: j.source.labels } : {}) }));
    const question = watcherBrief({ room, atWork, related: relatedOf([...room.map((e) => e.jobId), ...atWork.map((w) => w.jobId)]), ...run, at: o.clock.now().toISOString(), ...(o.lead ? { lead: o.lead(room) } : {}) });
    // The agent routes pick its model and effort (issue #3329 part 3); the watcher's own model fills an open one.
    const picked = o.calls?.pick({ subsystem: WATCHER_CALLER, tier: 'strong', own: { model: s.model } });
    const model = picked ? picked.agent.model : s.model, effort = picked?.agent.effort;
    store.tx(() => {
      const asked = o.directJobs().ask({
        requestId: `room-watcher-${randomUUID()}`, question, labels: [WATCHER_RUN_LABEL], priority: WATCHER_RUN_PRIORITY,
        ...(s.harness ? { executor: s.harness } : {}), ...runRoutingPolicy(model, effort),
      }, { person: WATCHER_BY, via: 'api' });
      const job = 'conflict' in asked ? undefined : asked.job;
      if (!job) return;
      if (job.accepted === false) {
        store.jobs.update(job.id, { accepted: true });
        store.events.append({ type: 'job.accepted', jobId: job.id, data: { by: 'watcher' } });
      }
      o.calls?.begin({
        class: 'supporting', caller: { subsystem: WATCHER_CALLER, actor: { kind: 'hopper' } }, scope: jobCallScope(job),
        callee: { ...(s.harness ? { harness: s.harness } : {}), ...(model ? { requestedModel: model } : {}), ...(effort ? { effort } : {}) },
        ...(picked ? { route: picked.use } : {}),
      });
      store.events.append({ type: STARTED, jobId: job.id, data: { trigger: run.trigger, ...(run.event ? { event: run.event } : {}), room: room.length, atWork: atWork.length } });
    });
  }

  async function pass(): Promise<void> {
    const s = store.settings.getRoomWatcher() ?? DEFAULT_ROOM_WATCHER;
    const runs = store.events.recent(OWN_RUNS, [STARTED]);
    const started = runs[0];
    let last: WatcherRunMark | undefined;
    if (started?.jobId) {
      let ended = store.events.recent(1, [ENDED], started.jobId)[0];
      const job = store.jobs.get(started.jobId);
      if (!ended && (!job || TERMINAL_STATUSES.includes(job.status))) {
        end(started, job);
        ended = store.events.recent(1, [ENDED], started.jobId)[0];
        await o.calls?.end({ jobId: started.jobId, subsystem: WATCHER_CALLER }, runDone(job));
      }
      last = { jobId: started.jobId, startedAt: started.at, ...(ended ? { endedAt: ended.at } : {}) };
    }
    const now = o.clock.now();
    const room = o.engine().waitingRoomView().jobs.filter((e) => gardens(s, { ...(e.repo ? { repo: e.repo } : {}), ...(e.source ? { source: e.source } : {}) }));
    const since = last?.startedAt ?? new Date(now.getTime() - s.sweepMinutes * 60_000).toISOString();
    const events = store.events.between(WATCHER_TRIGGER_EVENTS, since)
      .map((e) => ({ type: e.type, at: e.at, ...(e.jobId ? { jobId: e.jobId } : {}), ...(typeof e.data.by === 'string' ? { by: e.data.by } : {}) }));
    const run = nextRun({ settings: s, ...(last ? { last } : {}), events, ownJobs: new Set(runs.flatMap((r) => r.jobId ?? [])), roomSize: room.length, now, by: WATCHER_BY, ...(o.minGapMs !== undefined ? { minGapMs: o.minGapMs } : {}) });
    if (run) begin(s, room, run);
  }

  const lease = o.lease ?? soleLease();
  const check = (): Promise<void> => {
    if (!checking && !lease.hold().held) return Promise.resolve();
    checking ??= pass().catch((e: unknown) => o.logger.warn(`hopper: the waiting room watcher's check failed: ${(e as Error).message}`)).finally(() => { checking = undefined; });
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
