// The room's ordering snapshots (issue #3374 part 2, design.md "Ordering snapshots"): the order of the waiting room kept as a
// versioned record, tied to the time it was made and the fingerprint of the context that produced it. Each job has its place
// and the reasons for it, so "job X is at place Y because Z" is a read, not a guess, and the history says which change of
// context moved a job. A new snapshot is made only when the context changed. Pure.
import { createHash } from 'node:crypto';
import type { JobId } from './types.ts';
import { dependencyName, type RoomEntry, type RoomOrder } from './waiting-room.ts';

/** What placed the job and what holds it. `code` is for code, `text` for people. */
export interface PlaceReason {
  code: 'room-order' | 'priority' | 'age' | 'held' | 'wait-tag' | 'flagged' | 'blocked' | 'default' | 'review' | 'joined';
  text: string;
}

/**
 * One job of a snapshot: its place (1 first), its issue and title, what holds it and the reasons for its place. `from`: its
 * place in the snapshot before; absent when it was not in it. `changed`: its own context changed since the snapshot before.
 */
export interface OrderPlace {
  jobId: JobId; position: number; title?: string; repo?: string; number?: number; priority: number; level?: string;
  kind: RoomEntry['kind']; reasons: PlaceReason[]; from?: number; changed?: true;
}

/** The context a snapshot was made from: a short hash for each job of the room, and one for the room's order setting. */
export interface OrderContext { room: Record<string, string>; order: string }

/** The newest trigger event before the snapshot: its type, its job and who did it. Absent: a change that came with no event. */
export interface OrderCause { event: string; jobId?: string; by?: string }

/**
 * An ordering snapshot. `version` counts up from 1 (one per snapshot of the user); `fingerprint` is the digest of `context`;
 * `changed` names what changed since the snapshot before, in words; `jobs` is the room in its order.
 */
export interface OrderSnapshot {
  version: number; at: string; fingerprint: string; order: RoomOrder; cause?: OrderCause; changed: string[];
  context: OrderContext; jobs: OrderPlace[];
}

/** A snapshot without its jobs and context: one line of the history. */
export type OrderSnapshotHead = Pick<OrderSnapshot, 'version' | 'at' | 'fingerprint' | 'order' | 'cause' | 'changed'> & { jobs: number };

/** One job's place in one snapshot: the job's history. */
export interface JobPlaceAt { version: number; at: string; place?: OrderPlace; cause?: OrderCause; changed: string[] }

/** The snapshots the store keeps for each user; older ones are dropped. */
export const KEPT_SNAPSHOTS = 2000;
/** The most lines of change a snapshot keeps. */
export const MAX_ORDER_CHANGES = 20;

export interface OrderSnapshotRepository {
  /** Keep a snapshot; false when its version is kept already (another host made it). Drops all but the newest KEPT_SNAPSHOTS. */
  add(s: OrderSnapshot): boolean;
  latest(): OrderSnapshot | undefined;
  get(version: number): OrderSnapshot | undefined;
  /** The newest snapshots first, before `before` (a version) when given. */
  list(o?: { limit?: number; before?: number }): OrderSnapshot[];
}

const hash = (v: unknown): string => createHash('sha256').update(JSON.stringify(v)).digest('hex').slice(0, 12);
const sorted = (r: Record<string, string>): [string, string][] => Object.keys(r).sort().map((k) => [k, r[k]!]);

/** The context of the room (every job it holds, in any order) and its order setting. */
export function orderContext(room: readonly RoomEntry[], order: RoomOrder): OrderContext {
  return {
    room: Object.fromEntries(room.map((e) => [e.jobId, hash([
      e.repo ?? null, e.number ?? null, e.title ?? null, e.priority, e.level ?? null, e.kind, e.reason, e.queuedAt,
      e.dependsOn.map((d) => [d.repo, d.number, d.state]), e.on, e.roomRank ?? null, e.joinedInto ?? null,
    ])])),
    order: hash(order),
  };
}

/** The digest of a context. */
export const orderFingerprint = (c: OrderContext): string => hash([sorted(c.room), c.order]);

const nameOf = (e: Pick<RoomEntry, 'repo' | 'number' | 'title' | 'jobId'>): string =>
  (e.repo && e.number !== undefined ? `${e.repo}#${e.number}` : e.title ? e.title.slice(0, 80) : `job ${e.jobId.slice(0, 8)}`);

/** The reasons for one job's place: what put it there (the room order, its priority, its age), then what holds it. */
export function reasonsOf(e: RoomEntry, order: RoomOrder): PlaceReason[] {
  const out: PlaceReason[] = [];
  if (e.roomRank !== undefined) out.push({ code: 'room-order', text: `placed ${e.roomRank + 1} in the room order` });
  if (order === 'priority') out.push({ code: 'priority', text: `priority ${e.priority}${e.level ? ` (level ${e.level})` : ''}: higher priority goes first` });
  out.push({ code: 'age', text: `queued ${e.queuedAt.slice(0, 16).replace('T', ' ')} UTC: ${order === 'oldest' ? 'the oldest goes first' : 'older goes first at the same priority'}` });
  if (e.kind === 'blocked') out.push({ code: 'blocked', text: `blocked on ${(e.on.length ? e.on : e.dependsOn.filter((d) => d.state === 'open').map(dependencyName)).join(', ') || 'a dependency'}` });
  else if (e.kind === 'held') out.push({ code: 'held', text: 'held by a person' });
  else out.push({ code: e.kind, text: e.reason });
  if (e.joinedInto) out.push({ code: 'joined', text: `joined into job ${e.joinedInto.slice(0, 8)}` });
  return out;
}

/** What changed from the snapshot before to `now`, in words, at most MAX_ORDER_CHANGES lines. */
export function orderChanges(before: OrderSnapshot | undefined, now: OrderContext, room: readonly RoomEntry[]): string[] {
  if (!before) return ['the first snapshot'];
  const names = new Map([...before.jobs.map((p) => [p.jobId, nameOf(p)] as const), ...room.map((e) => [e.jobId, nameOf(e)] as const)]);
  const name = (id: string): string => names.get(id) ?? `job ${id.slice(0, 8)}`;
  const lines: string[] = [];
  for (const id of Object.keys(now.room)) {
    if (!Object.hasOwn(before.context.room, id)) lines.push(`entered the room: ${name(id)}`);
    else if (before.context.room[id] !== now.room[id]) lines.push(`changed in the room: ${name(id)}`);
  }
  for (const id of Object.keys(before.context.room)) if (!Object.hasOwn(now.room, id)) lines.push(`left the room: ${name(id)}`);
  if (before.context.order !== now.order) lines.push('the room order setting changed');
  return lines.length > MAX_ORDER_CHANGES ? [...lines.slice(0, MAX_ORDER_CHANGES - 1), `and ${lines.length - MAX_ORDER_CHANGES + 1} more`] : lines;
}

/**
 * The snapshot of `room` (in its order) made `at`, or undefined when its context is the one of `before`: nothing to keep.
 * Its version follows `before`'s.
 */
export function nextSnapshot(o: { room: readonly RoomEntry[]; order: RoomOrder; before?: OrderSnapshot; at: string; cause?: OrderCause }): OrderSnapshot | undefined {
  const context = orderContext(o.room, o.order);
  const fingerprint = orderFingerprint(context);
  if (o.before && o.before.fingerprint === fingerprint) return undefined;
  const was = new Map(o.before?.jobs.map((p) => [p.jobId, p.position]) ?? []);
  const jobs = o.room.map((e, i): OrderPlace => ({
    jobId: e.jobId, position: i + 1, ...(e.title ? { title: e.title } : {}), ...(e.repo ? { repo: e.repo } : {}), ...(e.number !== undefined ? { number: e.number } : {}),
    priority: e.priority, ...(e.level ? { level: e.level } : {}), kind: e.kind, reasons: reasonsOf(e, o.order),
    ...(was.has(e.jobId) ? { from: was.get(e.jobId)! } : {}),
    ...(o.before && Object.hasOwn(o.before.context.room, e.jobId) && o.before.context.room[e.jobId] !== context.room[e.jobId] ? { changed: true as const } : {}),
  }));
  return {
    version: (o.before?.version ?? 0) + 1, at: o.at, fingerprint, order: o.order, ...(o.cause ? { cause: o.cause } : {}),
    changed: orderChanges(o.before, context, o.room), context, jobs,
  };
}

/** A snapshot as one line of the history. */
export const headOf = (s: OrderSnapshot): OrderSnapshotHead => ({
  version: s.version, at: s.at, fingerprint: s.fingerprint, order: s.order, ...(s.cause ? { cause: s.cause } : {}), changed: s.changed, jobs: s.jobs.length,
});

/** One job's place in each snapshot, in the order given: absent `place` where it was not in the room. */
export const jobPlaces = (snapshots: readonly OrderSnapshot[], jobId: string): JobPlaceAt[] => snapshots.map((s) => {
  const place = s.jobs.find((p) => p.jobId === jobId);
  return { version: s.version, at: s.at, ...(place ? { place } : {}), ...(s.cause ? { cause: s.cause } : {}), changed: s.changed };
});
