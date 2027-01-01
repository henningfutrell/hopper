// The waiting room watcher (issue #3026, design.md "The waiting room watcher"): a short run gardens the waiting room and sends
// its acts; the hopper judges each against the watcher's autonomy level and the room as it is now (domain/room-watcher.ts),
// applies it, keeps it as a suggestion, or skips it, and keeps every act in the watcher trail with its trigger and level. A
// person confirms an act (a suggestion is then applied) or undoes it (an applied act is reverted). The wait tag always wins:
// the watcher promotes only a job nothing but the default disposition holds.
import type { Job } from '../domain/types.ts';
import { DEFAULT_ROOM_WATCHER, gardens, inQuietHours, judgeAct, leastLevel, parseDependency, watcherActProblem, watcherLevelOf, type RoomWatcherSettings, type RoomWatcherView, type WatcherAct, type WatcherActInput, type WatcherLevel, type WatcherTrigger } from '../domain/room-watcher.ts';
import { RUN_CHECKED, RUN_ENDED, RUN_SKIPPED, RUN_STARTED, watcherRunsOf } from '../domain/room-watcher-run.ts';
import type { EngineContext } from './context.ts';
import { nowIso } from './context.ts';
import { EngineError } from './errors.ts';
import { acceptJob, isWaiting, unacceptedJobs } from './queue-gate.ts';
import { roomHolds } from './waiting-room.ts';
import { inRoom, joinBlocked } from './room-joins.ts';

/** How many of the newest runs the watcher read lists, for the room log (part 3). */
const ROOM_LOG_RUNS = 20;

/** Who the watcher's acts are `by` on the events they share with a person's. */
export const WATCHER_BY = 'waiting room watcher';

export interface RoomWatcherCommands {
  /** The watcher's settings and its trail: every act, or the acts that name `jobId`, newest first. */
  roomWatcherView(q?: { jobId?: string; limit?: number }): RoomWatcherView;
  setRoomWatcher(watcher: RoomWatcherSettings, by: string): RoomWatcherSettings;
  /** One run's acts: each judged, applied or kept, in one transaction, in the order sent. 400: an act is malformed. */
  recordWatcherRun(run: { trigger: WatcherTrigger; event?: string; jobId?: string; acts: readonly WatcherActInput[] }, by: string): WatcherAct[];
  /** A person agrees with an act: a suggestion is applied now. 409: it was skipped or answered, or it cannot apply now. */
  confirmWatcherAct(id: string, by: string): WatcherAct;
  /** A person undoes an act: an applied act is reverted, a suggestion dropped. 409: it was skipped or answered, or it cannot be reverted now. */
  undoWatcherAct(id: string, by: string): WatcherAct;
}

/** The user's watcher: the setting, else the default. */
export const roomWatcherOf = (c: Pick<EngineContext, 'store'>): RoomWatcherSettings => c.store.settings.getRoomWatcher() ?? DEFAULT_ROOM_WATCHER;

const DAY_MS = 86_400_000;

/** The runs the watcher skipped (issue #3374): since the last run started, and in the last 24 hours. */
function skipsOf(c: EngineContext): RoomWatcherView['skipped'] {
  const { store } = c;
  const day = store.events.between([RUN_SKIPPED], new Date(c.clock.now().getTime() - DAY_MS).toISOString());
  const started = store.events.recent(1, [RUN_STARTED])[0];
  return { sinceLastRun: started ? store.events.between([RUN_SKIPPED], started.at).filter((e) => e.seq > started.seq).length : day.length, lastDay: day.length };
}

/** The watcher's pace (issue #3580): its routine checks and its agent runs in the last hour. */
function paceOf(c: EngineContext): RoomWatcherView['pace'] {
  const since = new Date(c.clock.now().getTime() - 3_600_000).toISOString();
  return { checks: c.store.events.between([RUN_CHECKED], since).length, runs: c.store.events.between([RUN_STARTED], since).length };
}

const notStarted = (j: Job): boolean => isWaiting(j) && j.attempts === 0 && j.pendingAnswer === undefined && j.resumeOn === undefined;
const refKey = (repo: string, number: number): string => `${repo.toLowerCase()}#${number}`;

/** Why `act` cannot apply to the room now, beyond the level: undefined when it can. */
function blockedNow(c: EngineContext, act: WatcherActInput, levelFor: (j: Job) => WatcherLevel): { why: string } | { level: WatcherLevel; hold?: Parameters<typeof judgeAct>[2]['hold']; jobIds?: string[] } {
  const watcher = roomWatcherOf(c);
  if (act.kind === 'reorder') {
    const jobs = (act.jobIds ?? []).map((id) => c.store.jobs.get(id)).filter(inRoom);
    if (!jobs.length) return { why: 'none of its jobs is in the waiting room' };
    return { level: leastLevel(jobs.map((j) => (gardens(watcher, j.source) ? levelFor(j) : 'off'))), jobIds: jobs.map((j) => j.id) };
  }
  const job = c.store.jobs.get(act.jobId!);
  if (!inRoom(job)) return { why: 'it is not in the waiting room' };
  if (!gardens(watcher, job.source)) return { why: 'the watcher does not garden its source' };
  if (act.kind === 'link') {
    const d = parseDependency(act.dependency!)!;
    if (job.source?.repo && job.source.number !== undefined && refKey(d.repo, d.number) === refKey(job.source.repo, job.source.number)) return { why: 'a job does not depend on itself' };
    if ((job.dependsOn ?? []).some((x) => refKey(x.repo, x.number) === refKey(d.repo, d.number))) return { why: `it depends on ${act.dependency} already` };
  }
  if (act.kind === 'join') {
    // Issue #3164 part 2: one work item, never a chain of joins.
    const why = joinBlocked(c, job, c.store.jobs.get(act.into!));
    if (why) return { why };
  }
  return { level: levelFor(job), hold: roomHolds(c, unacceptedJobs(c)).get(job.id) ?? 'review' };
}

/** Do `act` to the room, in the caller's transaction. A reorder keeps the room order it replaced. */
function apply(c: EngineContext, act: WatcherAct): WatcherAct {
  const { store } = c;
  if (act.kind === 'reorder') {
    const previousRanks: Record<string, number> = {};
    const listed = new Set(act.jobIds);
    for (const j of unacceptedJobs(c)) {
      if (j.roomRank !== undefined) previousRanks[j.id] = j.roomRank;
      if (j.roomRank !== undefined && !listed.has(j.id)) store.jobs.update(j.id, { roomRank: undefined });
    }
    act.jobIds!.forEach((id, rank) => store.jobs.update(id, { roomRank: rank }));
    store.events.append({ type: 'waiting_room.ordered', data: { by: WATCHER_BY, jobIds: [...act.jobIds!] } });
    return { ...act, previousRanks };
  }
  const job = store.jobs.get(act.jobId!)!;
  if (act.kind === 'promote') {
    const reason = job.roomReason;
    store.jobs.update(job.id, { roomReason: undefined, roomRank: undefined, roomFlag: undefined });
    acceptJob(c, job, 'watcher');
    store.events.append({ type: 'job.room_released', jobId: job.id, data: { by: WATCHER_BY, ...(reason ? { reason } : {}) } });
  } else if (act.kind === 'link') {
    const d = parseDependency(act.dependency!)!;
    store.jobs.update(job.id, { dependsOn: [...(job.dependsOn ?? []), { repo: d.repo, number: d.number, url: `https://github.com/${d.repo}/issues/${d.number}`, state: 'open', by: 'watcher' }] });
  } else if (act.kind === 'flag' || act.kind === 'hold' || act.kind === 'join') {
    store.jobs.update(job.id, { roomFlag: { actId: act.id, kind: act.kind, reason: act.reason, ...(act.into ? { into: act.into } : {}) } });
  }
  return act;
}

/** Revert an applied `act`, in the caller's transaction, or say why it cannot be. */
function revert(c: EngineContext, act: WatcherAct): void {
  const { store } = c;
  if (act.kind === 'reorder') {
    for (const j of unacceptedJobs(c)) store.jobs.update(j.id, { roomRank: act.previousRanks?.[j.id] });
    return;
  }
  const job = store.jobs.get(act.jobId!);
  if (!job) throw new EngineError('conflict', `job ${act.jobId} is gone`);
  if (act.kind === 'promote') {
    if (!notStarted(job)) throw new EngineError('conflict', `job ${job.id} has started or ended: a promotion is undone only before the job starts`);
    store.jobs.update(job.id, { accepted: false, userRank: undefined });
  } else if (act.kind === 'link') {
    const d = parseDependency(act.dependency!)!;
    store.jobs.update(job.id, { dependsOn: (job.dependsOn ?? []).filter((x) => !(x.by === 'watcher' && refKey(x.repo, x.number) === refKey(d.repo, d.number))) });
  } else if (job.roomFlag?.actId === act.id) {
    store.jobs.update(job.id, { roomFlag: undefined });
  }
}

const actedEvent = (a: WatcherAct) => ({
  type: 'waiting_room.watcher_acted' as const, ...(a.jobId ? { jobId: a.jobId } : {}),
  data: { actId: a.id, runId: a.runId, kind: a.kind, outcome: a.outcome, trigger: a.trigger, ...(a.event ? { event: a.event } : {}), level: a.level, reason: a.reason, ...(a.why ? { why: a.why } : {}), ...(a.jobIds ? { jobIds: a.jobIds } : {}), ...(a.dependency ? { dependency: a.dependency } : {}), ...(a.into ? { into: a.into } : {}) },
});

export function createRoomWatcherCommands(c: EngineContext): RoomWatcherCommands {
  const { store } = c;
  const answer = (id: string, how: 'confirmed' | 'undone', by: string, act: (a: WatcherAct) => void): WatcherAct => {
    const out = store.tx(() => {
      const a = store.watcherActs.get(id);
      if (!a) throw new EngineError('not_found', `watcher act ${id} not found`);
      if (a.settled) throw new EngineError('conflict', `watcher act ${id} was ${a.settled.how} already`);
      if (a.outcome === 'skipped') throw new EngineError('conflict', `watcher act ${id} was skipped: there is nothing to ${how === 'confirmed' ? 'confirm' : 'undo'}`);
      act(a);
      const next: WatcherAct = { ...store.watcherActs.get(id)!, settled: { how, by, at: nowIso(c) } };
      store.watcherActs.keep(next);
      store.events.append({ type: 'waiting_room.watcher_act_settled', ...(a.jobId ? { jobId: a.jobId } : {}), data: { actId: a.id, kind: a.kind, how, by } });
      return next;
    });
    c.trigger('waiting_room.watcher_act_settled');
    return out;
  };
  return {
    roomWatcherView: (q = {}) => ({
      settings: roomWatcherOf(c), defaults: DEFAULT_ROOM_WATCHER, acts: store.watcherActs.list(q),
      runs: watcherRunsOf([...store.events.recent(ROOM_LOG_RUNS, [RUN_STARTED]), ...store.events.recent(ROOM_LOG_RUNS + 1, [RUN_ENDED])]),
      skipped: skipsOf(c), pace: paceOf(c),
    }),

    setRoomWatcher(watcher, by) {
      store.tx(() => {
        store.settings.setRoomWatcher(watcher);
        store.events.append({ type: 'waiting_room.watcher_changed', data: { by, level: watcher.level, overrides: watcher.overrides.length, sources: watcher.sources.length, quietHours: watcher.quietHours !== undefined } });
      });
      return watcher;
    },

    recordWatcherRun(run, by) {
      const problem = run.acts.map(watcherActProblem).find((p) => p !== undefined);
      if (problem) throw new EngineError('invalid', problem);
      const watcher = roomWatcherOf(c);
      const quiet = inQuietHours(watcher.quietHours, c.clock.now());
      const runId = c.idGen();
      const kept = store.tx(() => run.acts.map((input) => {
        const now = blockedNow(c, input, (j) => watcherLevelOf(watcher, j.source));
        const base = { ...input, id: c.idGen(), runId, ...(run.jobId ? { runJobId: run.jobId } : {}), at: nowIso(c), trigger: run.trigger, ...(run.event ? { event: run.event } : {}) };
        let act: WatcherAct = 'why' in now
          ? { ...base, level: input.jobId ? watcherLevelOf(watcher, store.jobs.get(input.jobId)?.source) : watcher.level, outcome: 'skipped', why: now.why }
          : { ...base, ...(now.jobIds ? { jobIds: now.jobIds } : {}), level: now.level, ...judgeAct(input.kind, now.level, { hold: now.hold, quiet }) };
        if (act.outcome === 'applied') act = apply(c, act);
        store.watcherActs.keep(act);
        store.events.append(actedEvent(act));
        return act;
      }));
      if (kept.some((a) => a.outcome === 'applied')) c.trigger('waiting_room.watcher_acted');
      void by;
      return kept;
    },

    confirmWatcherAct: (id, by) => answer(id, 'confirmed', by, (a) => {
      if (a.outcome !== 'suggested') return;
      const now = blockedNow(c, a, () => 'auto-reorder');
      const judged = 'why' in now ? { outcome: 'skipped' as const, why: now.why } : judgeAct(a.kind, 'auto-reorder', { hold: now.hold, quiet: false });
      if (judged.outcome !== 'applied') throw new EngineError('conflict', `watcher act ${id} cannot apply now: ${judged.why}`);
      store.watcherActs.keep(apply(c, { ...a, ...('why' in now || !now.jobIds ? {} : { jobIds: now.jobIds }) }));
    }),

    undoWatcherAct: (id, by) => answer(id, 'undone', by, (a) => { if (a.outcome === 'applied') revert(c, a); }),
  };
}
