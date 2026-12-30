// The waiting room (issue #3025, design.md "The waiting room"): the hopper's pre-queue, in front of the queue gate's
// auto-accept. Before each Decision the room judges every job not yet accepted (domain/waiting-room.ts): what it holds the
// pre-sort does not accept, and the job keeps why (`roomReason`, shown as its hold reason). A person releases a job
// (accepted by the user) or holds a waiting one back in the room. The dependency pass reads, at most once a minute, the
// issues the room's jobs depend on, through the same reads as a wait check (`waitReads.endedWatched`), never a lane or an
// agent session: an issue closed, or a pull request merged or closed, ends that hold. So does the hopper's own word
// (issue #3330): the work-item ledger holds the issue's item `done` (its job's pull request merged, on the landing branch
// too, which closes no issue while the default branch is another), or the issue carries `hopper:done`. A job's pull
// request merged or a batch run promoted runs the pass at the next tick (`soon`), not a minute later.
import type { Job, JobId, QueueGateMode } from '../domain/types.ts';
import type { SourceItem } from '../domain/ports.ts';
import { DEFAULT_WAITING_ROOM, dependenciesIn, dependencyCycles, dependencyName, levelOf, planDependenciesOf, releasedDependencies, roomHoldOf, roomLabelChange, sortRoom, waitTagOf, type RoomDependency, type RoomEntry, type RoomHold, type WaitingRoomSettings, type WaitingRoomView } from '../domain/waiting-room.ts';
import { NOT_FOUND, type WatchedEnd, type WatchedRef } from '../domain/watched-items.ts';
import { GITLAB_SOURCE_KIND } from '../domain/gitlab-account.ts';
import type { WatcherAct } from '../domain/room-watcher.ts';
import type { EngineContext } from './context.ts';
import { EngineError } from './errors.ts';
import { acceptJob, gateOf, isWaiting, unacceptedJobs } from './queue-gate.ts';

/** How many engine ticks between two dependency passes: a minute at the default tick of 2 s. */
export const DEPENDENCY_CHECK_TICKS = 30;

/** The user's waiting room: the setting, else the default (the engine's, else `wait`). */
export function waitingRoomOf(c: Pick<EngineContext, 'store' | 'waitingRoomDefault'>): WaitingRoomSettings {
  const kept = c.store.settings.getWaitingRoom();
  if (kept) return kept;
  return c.waitingRoomDefault ? { ...DEFAULT_WAITING_ROOM, disposition: c.waitingRoomDefault } : DEFAULT_WAITING_ROOM;
}

/** Each job of `unaccepted` the room holds, and why. */
export function roomHolds(c: Pick<EngineContext, 'store' | 'waitingRoomDefault'>, unaccepted: readonly Job[]): Map<JobId, RoomHold> {
  const s = waitingRoomOf(c);
  const cycles = dependencyCycles(unaccepted);
  const holds = new Map<JobId, RoomHold>();
  for (const job of unaccepted) {
    const hold = roomHoldOf(job, s, cycles);
    if (hold) holds.set(job.id, hold);
  }
  return holds;
}

/**
 * The jobs of `unaccepted` the room lets go; each job keeps why the room holds it, written only when it changed. A job a person
 * released while an open dependency held it (issue #3555) is accepted by the user once nothing holds it, whatever the gate.
 */
export function judgeRoom(c: EngineContext, unaccepted: readonly Job[]): Job[] {
  const holds = roomHolds(c, unaccepted);
  const changed = unaccepted.filter((j) => j.roomReason !== holds.get(j.id)?.reason);
  const released = unaccepted.filter((j) => j.roomReleased && !holds.has(j.id));
  if (changed.length || released.length) c.store.tx(() => {
    for (const j of changed) c.store.jobs.update(j.id, { roomReason: holds.get(j.id)?.reason });
    for (const j of released) {
      c.store.jobs.update(j.id, { roomReleased: undefined });
      acceptJob(c, j, 'user');
      c.store.events.append({ type: 'job.room_released', jobId: j.id, data: { by: j.roomReleased!, ...(j.roomReason ? { reason: j.roomReason } : {}), dependenciesEnded: true } });
    }
  });
  return unaccepted.filter((j) => !holds.has(j.id) && !j.roomReleased);
}

/**
 * In the caller's transaction, a person's release or accept of `job` in the room (issue #3555): each dependency that flags it
 * is overridden (`releasedDependencies`). With an open dependency still holding it, it stays in the room, `roomReleased`, and
 * the hold that stands is returned; else it is accepted by the user, at `rank` of the user order when given.
 */
export function releaseInRoom(c: EngineContext, job: Job, by: string, cycles: ReadonlySet<string>, rank?: number): RoomHold | undefined {
  const dependsOn = releasedDependencies(job, by, cycles);
  const hold = roomHoldOf({ ...job, dependsOn, roomHeld: undefined, roomFlag: undefined, roomReleased: by }, waitingRoomOf(c));
  c.store.jobs.update(job.id, { roomHeld: undefined, roomRank: undefined, roomFlag: undefined, ...(dependsOn ? { dependsOn } : {}), roomReleased: hold ? by : undefined, roomReason: hold?.reason });
  if (!hold) acceptJob(c, job, 'user', rank);
  else if (rank !== undefined) c.store.jobs.update(job.id, { userRank: rank });
  return hold;
}

/** Why the gate, not the room, holds a job: the gate is set to review, or the pre-sort did not take it yet (its hourly limit). */
const gateReason = (mode: QueueGateMode): string => (mode === 'review' ? 'queue gate: review; accept it in the Queue view, or release it here' : 'queue gate: past its hourly limit, or not judged yet');

export interface WaitingRoomCommands {
  /** The room now: every waiting job not accepted, the room order first, then as the setting's `order` says. */
  waitingRoomView(): WaitingRoomView;
  setWaitingRoom(room: WaitingRoomSettings, by: string): WaitingRoomSettings;
  /** Release these jobs from the room: each is accepted by the user, so it may take a lane. 409: one is not in the room. */
  releaseFromRoom(jobIds: readonly string[], by: string): Job[];
  /** Hold these waiting jobs in the room until a person releases them. 409: one has started or is not waiting. */
  holdInRoom(jobIds: readonly string[], by: string): Job[];
  /** The room order: these jobs first, in this order; any other loses its place. 409: one is not in the room. */
  orderRoom(jobIds: readonly string[], by: string): Job[];
}

// The GitLab source sends its own rows of the same outbox (issue #1892 part 17), so a GitLab issue's label is kept the same way (part 4).
const LABELLED_KINDS: ReadonlySet<string> = new Set(['github', 'github-account', 'github-app', GITLAB_SOURCE_KIND]);

/**
 * In the caller's transaction, the outbox rows (act `room`) that put the wait label on `job`'s issue at a person's hold, or
 * take it off at a release (part 3; GitLab's, part 4): the hopper's database first, GitHub or GitLab after. None for a job
 * with no such issue.
 */
function keepLabelInStep(c: EngineContext, job: Job, act: 'hold' | 'release'): void {
  const src = job.source;
  if (!src?.repo || !LABELLED_KINDS.has(src.kind)) return;
  const { add, remove } = roomLabelChange(job, waitingRoomOf(c), act);
  const base = { source: src.source, repo: src.repo, key: src.key, act: 'room' as const, tag: `${act}:${job.id}` };
  const rows = [
    ...(remove.length ? [{ ...base, change: { op: 'remove_labels' as const, labels: remove } }] : []),
    ...(add.length ? [{ ...base, change: { op: 'add_labels' as const, labels: add } }] : []),
  ];
  if (rows.length) c.store.githubOutbox.add(rows, c.clock.now().toISOString());
}

/** How many of the newest watcher acts the room reads for each job's latest act (issue #3026 part 3). */
const LAST_ACTS = 300;

/** The newest watcher act that names each job, its own or a reorder's; none read when the room is empty. */
function lastActsOf(c: EngineContext, roomSize: number): Map<JobId, WatcherAct> {
  const last = new Map<JobId, WatcherAct>();
  if (roomSize === 0) return last;
  for (const a of c.store.watcherActs.list({ limit: LAST_ACTS })) for (const id of [...(a.jobId ? [a.jobId] : []), ...(a.jobIds ?? [])]) if (!last.has(id)) last.set(id, a);
  return last;
}

const levelField = (priority: number, s: WaitingRoomSettings): { level?: string } => {
  const level = levelOf(priority, s.priorityLevels);
  return level === undefined ? {} : { level };
};

const named = (c: EngineContext, ids: readonly string[], ok: (j: Job) => string | undefined): Job[] => ids.map((id) => {
  const job = c.store.jobs.get(id);
  if (!job) throw new EngineError('not_found', `job ${id} not found`);
  const why = ok(job);
  if (why) throw new EngineError('conflict', `job ${id} ${why}`);
  return job;
});

export function createWaitingRoomCommands(c: EngineContext): WaitingRoomCommands {
  const { store } = c;
  return {
    waitingRoomView() {
      const unaccepted = unacceptedJobs(c);
      const holds = roomHolds(c, unaccepted);
      const gate = gateOf(c).mode;
      const settings = waitingRoomOf(c);
      const lastActs = lastActsOf(c, unaccepted.length);
      const jobs = sortRoom(unaccepted.map((j): RoomEntry => {
        const hold = holds.get(j.id);
        const kind = hold?.kind ?? 'review';
        return {
          jobId: j.id, ...(j.source?.title ? { title: j.source.title } : {}), ...(j.source?.url ? { url: j.source.url } : {}), ...(j.source?.repo ? { repo: j.source.repo } : {}), ...(j.source?.number !== undefined ? { number: j.source.number } : {}), ...(j.source ? { source: j.source.source } : {}),
          priority: j.priority, queuedAt: j.createdAt, kind, reason: hold?.reason ?? gateReason(gate), ready: kind !== 'blocked' && kind !== 'flagged', on: hold?.on ?? [], dependsOn: j.dependsOn ?? [], ...(j.roomRank !== undefined ? { roomRank: j.roomRank } : {}),
          ...levelField(j.priority, settings), ...(lastActs.has(j.id) ? { lastAct: lastActs.get(j.id)! } : {}), ...(j.roomFlag?.kind === 'join' && j.roomFlag.into ? { joinedInto: j.roomFlag.into } : {}),
        };
      }), settings.order);
      return { settings, defaults: DEFAULT_WAITING_ROOM, gate, jobs };
    },

    setWaitingRoom(room, by) {
      store.tx(() => {
        store.settings.setWaitingRoom(room);
        store.events.append({ type: 'waiting_room.changed', data: { by, disposition: room.disposition, waitLabels: room.waitLabels, hotLabels: room.hotLabels, dependencyHolds: room.dependencyHolds, overrides: room.overrides.length, order: room.order, priorityLevels: room.priorityLevels.length } });
      });
      c.trigger('waiting_room.changed');
      return room;
    },

    releaseFromRoom(jobIds, by) {
      return store.tx(() => {
        const jobs = named(c, jobIds, (j) => (isWaiting(j) && j.accepted === false ? undefined : 'is not in the waiting room'));
        const unaccepted = unacceptedJobs(c);
        const holds = roomHolds(c, unaccepted);
        const cycles = dependencyCycles(unaccepted);
        return jobs.map((job) => {
          const reason = holds.get(job.id)?.reason ?? job.roomReason;
          keepLabelInStep(c, job, 'release');
          const still = releaseInRoom(c, job, by, cycles);
          store.events.append({ type: 'job.room_released', jobId: job.id, data: { by, ...(reason ? { reason } : {}), ...(still?.on ? { blockedOn: still.on } : {}) } });
          return store.jobs.get(job.id)!;
        });
      });
    },

    holdInRoom(jobIds, by) {
      return store.tx(() => {
        const jobs = named(c, jobIds, (j) => {
          if (!isWaiting(j)) return `is ${j.status}: only a waiting job can be held in the waiting room`;
          if (j.attempts > 0 || j.pendingAnswer !== undefined || j.resumeOn !== undefined) return 'has started: only a job that has not started can be held in the waiting room';
          return undefined;
        });
        return jobs.map((job) => {
          keepLabelInStep(c, job, 'hold');
          const next = store.jobs.update(job.id, { accepted: false, roomHeld: true, roomReleased: undefined, roomReason: 'waiting room: held by a person', userRank: undefined });
          store.events.append({ type: 'job.room_held', jobId: job.id, data: { by } });
          return next;
        });
      });
    },

    orderRoom(jobIds, by) {
      return store.tx(() => {
        named(c, jobIds, (j) => (isWaiting(j) && j.accepted === false ? undefined : 'is not in the waiting room'));
        const listed = new Set(jobIds);
        for (const j of unacceptedJobs(c)) if (j.roomRank !== undefined && !listed.has(j.id)) store.jobs.update(j.id, { roomRank: undefined });
        const jobs = jobIds.map((id, rank) => store.jobs.update(id, { roomRank: rank }));
        store.events.append({ type: 'waiting_room.ordered', data: { by, jobIds: [...jobIds] } });
        return jobs;
      });
    },
  };
}

/**
 * A waiting job that has not started follows its item's labels, order aside, in the caller's transaction: in the room, a wait
 * tag taken off lets it go and a hot tag added sends it on; accepted, a wait tag added puts it back in the room (part 3), as
 * `job.room_returned`. Whether they changed.
 */
export function followLabels(c: Pick<EngineContext, 'store' | 'waitingRoomDefault'>, job: Job, labels: readonly string[]): boolean {
  const sorted = (l: readonly string[] | undefined) => [...(l ?? [])].sort().join('\n');
  const inRoom = isWaiting(job) && job.accepted === false;
  const notStarted = isWaiting(job) && job.attempts === 0 && job.pendingAnswer === undefined && job.resumeOn === undefined;
  if ((!inRoom && !notStarted) || !job.source || sorted(job.source.labels) === sorted(labels)) return false;
  const source = { ...c.store.jobs.get(job.id)!.source!, labels: [...labels] };
  c.store.jobs.update(job.id, { source });
  const room = waitingRoomOf(c);
  const label = waitTagOf({ source }, room);
  // Only a tag just added: a person's Release of a tagged job stands until the tag comes off and goes on again.
  if (!inRoom && !job.spec.tend && label && !waitTagOf(job, room)) {
    c.store.jobs.update(job.id, { accepted: false, userRank: undefined });
    c.store.events.append({ type: 'job.room_returned', jobId: job.id, data: { label } });
  }
  return true;
}

/**
 * What a new job of `item` depends on: the issues its text names, then the blockers of its plan task in the kept work plans
 * (part 4, design.md "Planned work"), once each. Read once, at intake.
 */
export function intakeDependencies(c: Pick<EngineContext, 'store'>, item: Pick<SourceItem, 'text' | 'body' | 'repo' | 'number'>): RoomDependency[] {
  const named = dependenciesIn(item.text?.body ?? item.body, item.repo, item.number);
  if (!item.repo || item.number === undefined) return named;
  return planDependenciesOf(c.store.workPlans.list(), item.repo, item.number, named);
}

const depKey = (repo: string, number: number): string => `${repo.toLowerCase()}#${number}`;

/**
 * In the caller's transaction, after a person accepted the new text of `job`'s item (issue #3552): its dependencies read
 * again from `body`, as at intake. One it still names keeps what the dependency pass read of it; one it names now is open;
 * one it no longer names holds it no more; one the watcher linked stays. An accepted job that has not started goes back to
 * the room when an open one was added, as at a wait tag. `job.dependencies_changed` when they changed.
 */
export function rereadDependencies(c: Pick<EngineContext, 'store'>, job: Job, body: string): Job {
  const before = job.dependsOn ?? [];
  const kept = new Map(before.map((d) => [depKey(d.repo, d.number), d]));
  const read = intakeDependencies(c, { body, repo: job.source?.repo, number: job.source?.number }).map((d) => kept.get(depKey(d.repo, d.number)) ?? d);
  const named = new Set(read.map((d) => depKey(d.repo, d.number)));
  const deps = [...read, ...before.filter((d) => d.by === 'watcher' && !named.has(depKey(d.repo, d.number)))];
  const now = new Set(deps.map((d) => depKey(d.repo, d.number)));
  const added = deps.filter((d) => !kept.has(depKey(d.repo, d.number)));
  const removed = before.filter((d) => !now.has(depKey(d.repo, d.number)));
  if (!added.length && !removed.length) return job;
  const notStarted = isWaiting(job) && job.accepted !== false && job.attempts === 0 && job.pendingAnswer === undefined && job.resumeOn === undefined && !job.spec.tend;
  const returned = notStarted && added.some((d) => d.state === 'open');
  const next = c.store.jobs.update(job.id, { dependsOn: deps.length ? deps : undefined, ...(returned ? { accepted: false, userRank: undefined } : {}) });
  c.store.events.append({ type: 'job.dependencies_changed', jobId: job.id, data: { added: added.map(dependencyName), removed: removed.map(dependencyName), open: deps.filter((d) => d.state === 'open').length, returned } });
  return next;
}

/** The events after which a dependency may have ended (issue #3330): the pass runs at the next tick. */
export const DEPENDENCY_CHECK_EVENTS: ReadonlySet<string> = new Set(['job.pull_request_merged', 'job.finished', 'landing_batch.promoted', 'work_item.issue_closed', 'job.dependencies_changed']);

/** The dependency pass: one at a time, at most once each `everyMs`, or at the next tick after `soon`. */
export function createDependencyChecks(c: EngineContext, everyMs: number): { run(): Promise<void>; soon(): void } {
  let busy = false;
  let lastMs = -Infinity;
  return {
    soon() { lastMs = -Infinity; },
    async run() {
      const now = c.clock.now().getTime();
      if (busy || now - lastMs < everyMs || !c.waitReads) return;
      busy = true;
      lastMs = now;
      try {
        for (const job of unacceptedJobs(c).filter((j) => j.dependsOn?.some((d) => d.state === 'open'))) {
          if (c.stopping()) return;
          await checkJob(c, job);
        }
      } finally {
        busy = false;
      }
    },
  };
}

/** Whether the work-item ledger holds `d`'s item done (issue #3330): the hopper's own job for it ended and its pull request merged. */
const ledgerDone = (c: Pick<EngineContext, 'store'>, d: RoomDependency): boolean =>
  c.store.workItems.get(d.url)?.state === 'done' || c.store.workItems.get(`https://github.com/${d.repo}/issues/${d.number}`)?.state === 'done';

/**
 * What the dependency pass keeps of an end it read (issue #3555): only a merged change meets a dependency — an issue a merged
 * pull request closed (`merged` on its end), a pull request merged, or the hopper's own word (`done`); an issue or a pull request closed
 * with no merged change is `unmerged`, which flags the job for a person.
 */
const dependencyStateOf = (e: Pick<WatchedEnd, 'state' | 'merged'>): RoomDependency['state'] => (e.state === NOT_FOUND ? 'not_found' : e.merged || e.state === 'merged' || e.state === 'done' ? 'ended' : 'unmerged');

/** Read `job`'s open dependencies; record each that ended or cannot be read. The ledger first: a done item needs no read. */
async function checkJob(c: EngineContext, job: Job): Promise<void> {
  const open = (job.dependsOn ?? []).filter((d) => d.state === 'open');
  const done = open.filter((d) => ledgerDone(c, d));
  const refs: WatchedRef[] = open.filter((d) => !done.includes(d)).map((d) => ({ kind: 'issue', repo: d.repo, number: d.number }));
  const read = refs.length === 0 ? [] : await c.waitReads!.endedWatched(job, refs).catch((e: unknown) => {
    console.warn(`hopper: reading the issues job ${job.id} depends on failed, read again later: ${(e as Error).message}`);
    return undefined;
  });
  const ended: Pick<WatchedEnd, 'ref' | 'state' | 'merged'>[] = [...done.map((d) => ({ ref: { kind: 'issue', repo: d.repo, number: d.number } as WatchedRef, state: 'done' })), ...read ?? []];
  if (!ended.length) return;
  const states = new Map(ended.map((e) => [e.ref.kind === 'issue' ? depKey(e.ref.repo, e.ref.number) : '', e]));
  const woke = c.store.tx(() => {
    const now = c.store.jobs.get(job.id);
    if (!now || !isWaiting(now) || now.accepted !== false) return false;
    const deps: RoomDependency[] = (now.dependsOn ?? []).map((d) => {
      const state = d.state === 'open' ? states.get(depKey(d.repo, d.number)) : undefined;
      return state === undefined ? d : { ...d, state: dependencyStateOf(state) };
    });
    const changed = deps.filter((d, i) => d.state !== now.dependsOn![i]!.state);
    if (!changed.length) return false;
    c.store.jobs.update(job.id, { dependsOn: deps });
    for (const d of changed) c.store.events.append({ type: 'job.dependency_ended', jobId: job.id, data: { dependency: dependencyName(d), url: d.url, state: d.state as 'ended' | 'unmerged' | 'not_found', open: deps.filter((x) => x.state === 'open').length } });
    return true;
  });
  if (woke) c.trigger('job.dependency_ended');
}
