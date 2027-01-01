// The waiting room watcher's runs (issue #3026 part 2, design.md "The waiting room watcher: its runs"). Every check, on the
// host that holds its lease, the service ends the last run when its job ended — the acts its result names are judged and
// kept as any run's (`recordWatcherRun`), in the transaction that records the end — and starts a new one only when what the
// watcher reads changed since the last run (`nextRun`, issue #3374): its context fingerprint, never the time. An event that
// changed nothing is counted as a skip (`waiting_room.watcher_run_skipped`). A run is a look-only direct query whose job the watcher's brief tells
// what to garden; it is accepted at once (`job.accepted { by: watcher }`), so it never waits in the room it gardens. No run
// holds a lane or a session while it waits: between runs nothing of the watcher is at work. The trail of runs is two events
// on the run's job, `waiting_room.watcher_run_started` and `…_run_ended`, so a stop loses nothing: the next check, on any
// host, ends what the last one started. Each run is one `supporting` agent-call record of its job (issue #3319, caller
// `room-watcher`): started with the run, completed with its end — on any host, after a restart too. Issue #3580: on a change
// the service first makes the routine check itself (`routineCheck`, `waiting_room.watcher_checked`): it proposes the clear
// promotions, judged as a run's acts, and starts a run only when a job that entered or changed needs judgment.
import { randomUUID } from 'node:crypto';
import { jobCallScope, runDone, type AgentCalls } from '../domain/agent-calls.ts';
import { runRoutingPolicy } from '../domain/agent-routes.ts';
import type { DirectJobs } from '../direct-jobs/index.ts';
import { soleLease, type SweepLease } from '../domain/leases.ts';
import type { Clock } from '../domain/ports.ts';
import { DEFAULT_ROOM_WATCHER, gardens, type RoomWatcherSettings, type WatcherTrigger } from '../domain/room-watcher.ts';
import { nextRun, parseWatcherActs, RUN_CHECKED, RUN_ENDED, RUN_SKIPPED, RUN_STALE_MS, RUN_STARTED, WATCHER_RUN_LABEL, WATCHER_TRIGGER_EVENTS, unreadWhy, watcherBrief, watcherOn, type AtWork, type WatcherRunMark } from '../domain/room-watcher-run.ts';
import { contextAfterRun, contextOf, fingerprintOf, watcherContext, type WatcherContext } from '../domain/room-watcher-context.ts';
import { changedInRoom, routineCheck } from '../domain/room-watcher-check.ts';
import { inQuietHours, type WatcherAct } from '../domain/room-watcher.ts';
import type { UserStore } from '../domain/store.ts';
import { TERMINAL_STATUSES, type DomainEvent, type Job } from '../domain/types.ts';
import type { RoomEntry, WaitingRoomView } from '../domain/waiting-room.ts';
import { nextSnapshot } from '../domain/room-order.ts';
import { relatedJobsOf, type RelatedJobs } from '../domain/signals.ts';
import type { Engine } from '../engine/index.ts';
import { WATCHER_BY } from '../engine/room-watcher.ts';

/** How often the service looks for a change: it starts a run only when what the watcher reads changed, never on time alone. */
export const WATCHER_RUNS_EVERY_MS = 30_000;
/** A run's priority: a garden tended late is no use, so it goes before the work it orders. */
export const WATCHER_RUN_PRIORITY = 90;
/** How many earlier runs' jobs are known as the watcher's own, so their events start no run. */
const OWN_RUNS = 20;
const STARTED = RUN_STARTED, ENDED = RUN_ENDED, SKIPPED = RUN_SKIPPED, CHECKED = RUN_CHECKED;
/** How far back the first check reads trigger events, with no run or skip before it: only to name a cause. */
const FIRST_LOOK_MS = 3_600_000;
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

/** The jobs the applied acts among `kept` named: what the next check compares as it is after them (issue #3374). */
const touchedBy = (kept: readonly WatcherAct[]): Set<string> =>
  new Set(kept.filter((a) => a.outcome === 'applied').flatMap((a) => [...(a.jobId ? [a.jobId] : []), ...(a.jobIds ?? []), ...(a.into ? [a.into] : [])]));

/**
 * The jobs with an act a person has not answered yet: a routine check does not propose them again. A promotion the quiet
 * hours held back counts only while they last: when they end, the check proposes it again.
 */
const pendingOf = (room: readonly RoomEntry[], quiet: boolean): Set<string> => new Set(room.filter(({ lastAct: a }) =>
  a?.kind === 'promote' && a.outcome === 'suggested' && !a.settled && (quiet || !a.why?.startsWith('quiet hours'))).map((e) => e.jobId));

const startOf = (e: DomainEvent): { trigger: WatcherTrigger; event?: string } => ({ trigger: e.data.trigger as WatcherTrigger, ...(typeof e.data.event === 'string' ? { event: e.data.event } : {}) });

export function createWatcherRuns(o: WatcherRunsOptions): WatcherRuns {
  const { store } = o;
  let timer: ReturnType<typeof setInterval> | undefined;
  let checking: Promise<void> | undefined;

  /** The jobs at work, as the brief and the context read them: never a watcher run's own. */
  function atWorkNow(): AtWork[] {
    return store.jobs.list({ status: AT_WORK }).filter((j) => !j.source?.labels?.includes(WATCHER_RUN_LABEL))
      .map((j) => ({ jobId: j.id, status: j.status, ...(j.source?.title ? { title: j.source.title } : {}), ...(j.source?.repo ? { repo: j.source.repo } : {}), ...(j.source?.number !== undefined ? { number: j.source.number } : {}), ...(j.source?.labels ? { labels: j.source.labels } : {}) }));
  }

  /** The room the watcher gardens, the jobs at work and its context now. `view`: the room read already. */
  function now(s: RoomWatcherSettings, view = o.engine().waitingRoomView()): { room: RoomEntry[]; atWork: AtWork[]; context: WatcherContext } {
    const room = view.jobs.filter((e) => gardens(s, { ...(e.repo ? { repo: e.repo } : {}), ...(e.source ? { source: e.source } : {}) }));
    const atWork = room.length ? atWorkNow() : [];
    return { room, atWork, context: watcherContext({ room, atWork, settings: s, quiet: inQuietHours(s.quietHours, o.clock.now()) }) };
  }

  /** End the run `started` began, now that its job ended or is gone: its acts kept, in one transaction with its end. */
  function end(s: RoomWatcherSettings, started: DomainEvent, job: Job | undefined): void {
    const jobId = started.jobId!;
    store.tx(() => {
      if (store.events.recent(1, [ENDED], jobId).length) return;
      if (job?.status !== 'finished') {
        store.events.append({ type: ENDED, jobId, data: { outcome: 'failed', acts: 0, dropped: 0, error: job ? (job.error ?? job.status).slice(0, 300) : 'its job is gone' } });
        return;
      }
      const read = parseWatcherActs(job.result);
      const kept = read.acts.length ? o.engine().recordWatcherRun({ ...startOf(started), jobId, acts: read.acts }, WATCHER_BY) : [];
      // What the next check compares with (issue #3374): the jobs its applied acts named, as they are after them.
      const touched = touchedBy(kept);
      const read0 = contextOf(started.data.context);
      const after = read0 && touched.size ? contextAfterRun(read0, now(s).context, touched) : undefined;
      store.events.append({ type: ENDED, jobId, data: { outcome: read.found ? 'recorded' : 'unread', acts: kept.length, dropped: read.dropped, ...(read.found ? {} : { error: unreadWhy(job.result).slice(0, 300) }), ...(after ? { context: after } : {}) } });
    });
  }

  /** Each job's name for the run's lines of change: its issue, else its title. */
  const namesOf = (at: { room: readonly RoomEntry[]; atWork: readonly AtWork[] }): Map<string, string> => new Map([...at.room, ...at.atWork]
    .flatMap((e) => (e.repo && e.number !== undefined ? [[e.jobId, `${e.repo}#${e.number}`] as const] : e.title ? [[e.jobId, e.title.slice(0, 80)] as const] : [])));

  /** The jobs among `jobIds` whose Signals share an entity link (issue #3164 part 2), in that order. */
  function relatedOf(jobIds: readonly string[]): RelatedJobs[] {
    const keys = new Set(jobIds.flatMap((id) => store.jobs.get(id)?.source?.key ?? []));
    return relatedJobsOf([...keys].flatMap((k) => store.signals.byKey(k) ?? []), jobIds);
  }

  /** Start a run: its look-only job, accepted at once, and the start on the trail, in one transaction. */
  function begin(s: RoomWatcherSettings, at: ReturnType<typeof now>, run: { trigger: WatcherTrigger; event?: string; changed: string[] }): void {
    const { room, atWork, context } = at;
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
      store.events.append({ type: STARTED, jobId: job.id, data: { trigger: run.trigger, ...(run.event ? { event: run.event } : {}), room: room.length, atWork: atWork.length, fingerprint: fingerprintOf(context), changed: run.changed, context } });
    });
  }

  /**
   * The routine check on a change (issue #3580): the clear promotions proposed and judged as a run's acts, and its record, in
   * one transaction; then a run only when a job that entered or changed since `baseline` needs judgment, on the room as the
   * promotions left it.
   */
  function routine(s: RoomWatcherSettings, at: ReturnType<typeof now>, baseline: WatcherContext | undefined, run: { trigger: WatcherTrigger; event?: string; changed: string[] }): void {
    const ids = [...at.room.map((e) => e.jobId), ...at.atWork.map((w) => w.jobId)];
    const check = routineCheck({
      room: at.room, atWork: at.atWork, changed: changedInRoom(baseline, at.context), related: relatedOf(ids), names: namesOf(at),
      pending: pendingOf(at.room, at.context.quiet === true),
    });
    store.tx(() => {
      const kept = check.acts.length ? o.engine().recordWatcherRun({ trigger: run.trigger, ...(run.event ? { event: run.event } : {}), acts: check.acts }, WATCHER_BY) : [];
      const touched = touchedBy(kept);
      const after = touched.size ? contextAfterRun(at.context, now(s).context, touched) : at.context;
      store.events.append({ type: CHECKED, data: {
        trigger: run.trigger, ...(run.event ? { event: run.event } : {}), room: at.room.length, changed: run.changed,
        promoted: kept.filter((a) => a.kind === 'promote' && a.outcome === 'applied').length, acts: kept.length,
        judgment: check.judgment, fingerprint: fingerprintOf(after), context: after,
      } });
    });
    if (!check.judgment.length) return;
    const left = now(s);
    if (left.room.length) begin(s, left, { ...run, changed: [...run.changed, ...check.judgment.map((j) => `needs judgment: ${j}`)] });
  }

  /**
   * Keep a snapshot of the room's order when its context changed since the last one (issue #3374 part 2), watcher on or off;
   * its cause is the newest trigger event since that one.
   */
  function snapshot(view: WaitingRoomView): void {
    const before = store.orderSnapshots.latest();
    const made = nextSnapshot({ room: view.jobs, order: view.settings.order, ...(before ? { before } : {}), at: o.clock.now().toISOString() });
    if (!made) return;
    const e = before ? store.events.between(WATCHER_TRIGGER_EVENTS, before.at).at(-1) : undefined;
    const cause = e ? { event: e.type, ...(e.jobId ? { jobId: e.jobId } : {}), ...(typeof e.data.by === 'string' ? { by: e.data.by } : {}) } : undefined;
    store.orderSnapshots.add({ ...made, ...(cause ? { cause } : {}) });
  }

  async function pass(): Promise<void> {
    const s = store.settings.getRoomWatcher() ?? DEFAULT_ROOM_WATCHER;
    const runs = store.events.recent(OWN_RUNS, [STARTED]);
    const started = runs[0];
    let last: WatcherRunMark | undefined;
    let baseline: WatcherContext | undefined;
    if (started?.jobId) {
      let ended = store.events.recent(1, [ENDED], started.jobId)[0];
      const job = store.jobs.get(started.jobId);
      if (!ended && (!job || TERMINAL_STATUSES.includes(job.status))) {
        end(s, started, job);
        ended = store.events.recent(1, [ENDED], started.jobId)[0];
        await o.calls?.end({ jobId: started.jobId, subsystem: WATCHER_CALLER }, runDone(job));
      }
      last = { jobId: started.jobId, startedAt: started.at, ...(ended ? { endedAt: ended.at } : {}) };
      baseline = contextOf(ended?.data.context) ?? contextOf(started.data.context);
    }
    // A routine check after the last run (issue #3580): what it left is what the next check compares with.
    const checked = store.events.recent(1, [CHECKED])[0];
    if (checked && (!started || checked.seq > started.seq)) baseline = contextOf(checked.data.context) ?? baseline;
    const view = o.engine().waitingRoomView();
    snapshot(view);
    // Off, or a run at work: no run starts.
    if (!watcherOn(s) || (last && !last.endedAt && o.clock.now().getTime() - Date.parse(last.startedAt) < RUN_STALE_MS)) return;
    const at = now(s, view);
    if (at.room.length === 0) return;
    const skipped = store.events.recent(1, [SKIPPED])[0];
    const mark = [started, skipped, checked].filter((e): e is DomainEvent => e !== undefined).sort((a, b) => b.seq - a.seq)[0];
    const since = mark?.at ?? new Date(o.clock.now().getTime() - FIRST_LOOK_MS).toISOString();
    const events = store.events.between(WATCHER_TRIGGER_EVENTS, since)
      .map((e) => ({ seq: e.seq, type: e.type, ...(e.jobId ? { jobId: e.jobId } : {}), ...(typeof e.data.by === 'string' ? { by: e.data.by } : {}) }));
    const decision = nextRun({
      settings: s, ...(last ? { last } : {}), ...(baseline ? { baseline } : {}), context: at.context, names: namesOf(at), events, afterSeq: mark?.seq ?? 0,
      ownJobs: new Set(runs.flatMap((r) => r.jobId ?? [])), roomSize: at.room.length, now: o.clock.now(), by: WATCHER_BY, ...(o.minGapMs !== undefined ? { minGapMs: o.minGapMs } : {}),
    });
    if (decision && 'start' in decision) routine(s, at, baseline, decision.start);
    else if (decision) store.events.append({ type: SKIPPED, data: { ...decision.skip, fingerprint: fingerprintOf(at.context) } });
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
