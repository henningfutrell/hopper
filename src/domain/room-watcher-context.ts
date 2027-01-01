// The waiting room watcher's context fingerprint (issue #3374, design.md "The waiting room watcher runs on change"): what a
// run reads, kept as a short hash for each job of the room, each job at work and the watcher's setting. A run starts only
// when the context now differs from the one the last run left; the change, in words, is kept on the run. Pure.
import { createHash } from 'node:crypto';
import type { RoomWatcherSettings } from './room-watcher.ts';
import type { RoomEntry } from './waiting-room.ts';

/**
 * What a run reads, as hashes: `room`, each job of the room it gardens (what holds it, its priority, level, dependencies, room
 * rank, title and issue); `atWork`, each job at work on an issue; `settings`, the watcher's setting. `ready`: the room holds a
 * job ready to promote. The jobs at work count only then: a lane that frees or fills matters to no other room. `quiet`: it
 * was read in the watcher's quiet hours (issue #3580), so their end is a change: a promotion held back by them is made then.
 */
export interface WatcherContext { room: Record<string, string>; atWork: Record<string, string>; settings: string; ready: boolean; quiet?: true }

/** A job at work, as the context reads it. */
export interface ContextWork { jobId: string; repo?: string; number?: number; title?: string; labels?: readonly string[] }

/** The most lines of change a run keeps; the rest are counted on the last line. */
export const MAX_CHANGES = 20;

const hash = (v: unknown): string => createHash('sha256').update(JSON.stringify(v)).digest('hex').slice(0, 12);
const sorted = (r: Record<string, string>): [string, string][] => Object.keys(r).sort().map((k) => [k, r[k]!]);

/** The context of `room` (the jobs the watcher gardens), the jobs at work and the setting. */
export function watcherContext(o: { room: readonly RoomEntry[]; atWork: readonly ContextWork[]; settings: RoomWatcherSettings; quiet?: boolean }): WatcherContext {
  const room = Object.fromEntries(o.room.map((e) => [e.jobId, hash([
    e.repo ?? null, e.number ?? null, e.title ?? null, e.source ?? null, e.priority, e.level ?? null, e.kind, e.reason,
    e.dependsOn.map((d) => [d.repo, d.number, d.state]), e.roomRank ?? null, e.joinedInto ?? null,
  ])]));
  const atWork = Object.fromEntries(o.atWork.filter((w) => w.repo).map((w) => [w.jobId, hash([w.repo, w.number ?? null, w.title ?? null, [...(w.labels ?? [])].sort()])]));
  const s = o.settings;
  return {
    room, atWork, ready: o.room.some((e) => e.kind === 'default'),
    settings: hash([s.level, s.overrides.map((x) => [x.scope, x.name, x.level]), [...s.sources].sort(), s.harness ?? null, s.model ?? null, s.quietHours ?? null]),
    ...(o.quiet ? { quiet: true as const } : {}),
  };
}

const counted = (c: WatcherContext): Record<string, string> => (c.ready ? c.atWork : {});

/** The digest of a context: one hash of all it counts. */
export const fingerprintOf = (c: WatcherContext): string => hash([sorted(c.room), sorted(counted(c)), c.settings, ...(c.quiet ? ['quiet'] : [])]);

/** Whether two contexts count the same: the jobs at work are compared only while both rooms hold a ready job. */
export function sameContext(a: WatcherContext, b: WatcherContext): boolean {
  const same = (x: Record<string, string>, y: Record<string, string>): boolean => JSON.stringify(sorted(x)) === JSON.stringify(sorted(y));
  return a.settings === b.settings && a.ready === b.ready && a.quiet === b.quiet && same(a.room, b.room) && (!a.ready || same(a.atWork, b.atWork));
}

/**
 * What changed from `before` to `now`, in words, at most MAX_CHANGES lines. `names`: a job's issue (`owner/name#N`) or title,
 * for its line; else the start of its id.
 */
export function contextChanges(before: WatcherContext | undefined, now: WatcherContext, names: ReadonlyMap<string, string>): string[] {
  if (!before) return ['no fingerprint of an earlier run'];
  const name = (id: string): string => names.get(id) ?? `job ${id.slice(0, 8)}`;
  const lines: string[] = [];
  const diff = (a: Record<string, string>, b: Record<string, string>, entered: string, changed: string, left: string): void => {
    for (const id of Object.keys(b)) {
      if (!Object.hasOwn(a, id)) lines.push(`${entered}: ${name(id)}`);
      else if (a[id] !== b[id]) lines.push(`${changed}: ${name(id)}`);
    }
    for (const id of Object.keys(a)) if (!Object.hasOwn(b, id)) lines.push(`${left}: ${name(id)}`);
  };
  diff(before.room, now.room, 'entered the room', 'changed in the room', 'left the room');
  if (before.ready !== now.ready) lines.push(now.ready ? 'the room holds a ready job' : 'the room holds no ready job');
  else if (now.ready) diff(before.atWork, now.atWork, 'started work', 'changed at work', 'ended work');
  if (before.settings !== now.settings) lines.push('the watcher setting changed');
  if (before.quiet !== now.quiet) lines.push(now.quiet ? 'the quiet hours started' : 'the quiet hours ended');
  return lines.length > MAX_CHANGES ? [...lines.slice(0, MAX_CHANGES - 1), `and ${lines.length - MAX_CHANGES + 1} more`] : lines;
}

/**
 * The context a run leaves for the next one to compare with: what it read, but each job its applied acts named (`touched`) as
 * it is now. So the run's own acts start no run, and any other change since it started still does.
 */
export function contextAfterRun(started: WatcherContext, now: WatcherContext, touched: ReadonlySet<string>): WatcherContext {
  if (touched.size === 0) return started;
  const merge = (a: Record<string, string>, b: Record<string, string>): Record<string, string> => {
    const out = { ...a };
    for (const id of touched) {
      if (Object.hasOwn(b, id)) out[id] = b[id]!;
      else delete out[id];
    }
    return out;
  };
  // Whether a ready job is left follows the acts; a change of another job shows in its own hash.
  return { room: merge(started.room, now.room), atWork: merge(started.atWork, now.atWork), settings: started.settings, ready: now.ready, ...(started.quiet ? { quiet: true as const } : {}) };
}

/** A context kept in an event's data, or undefined when it is none (a run of a build before issue #3374). */
export function contextOf(v: unknown): WatcherContext | undefined {
  if (!v || typeof v !== 'object') return undefined;
  const c = v as Partial<WatcherContext>;
  const map = (m: unknown): m is Record<string, string> => !!m && typeof m === 'object' && !Array.isArray(m) && Object.values(m).every((x) => typeof x === 'string');
  return map(c.room) && map(c.atWork) && typeof c.settings === 'string' && typeof c.ready === 'boolean'
    ? { room: c.room, atWork: c.atWork, settings: c.settings, ready: c.ready, ...(c.quiet === true ? { quiet: true as const } : {}) } : undefined;
}
