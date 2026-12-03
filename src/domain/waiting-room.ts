// The waiting room (issue #3025, design.md "The waiting room"): the hopper's pre-queue. A job the queue gate would
// auto-accept waits in the room instead, unaccepted and with no lane, while one of these holds it: a person held it, it
// carries the wait tag, an issue it depends on is open (a dependency hold), or the default disposition is `wait` and it
// carries no hot tag. A person's Release takes it out. Its settings, the dependencies an issue's text names, why a job
// waits, and the cycles among waiting jobs' dependencies. Pure.
import type { Job, JobId, QueueGateMode } from './types.ts';
import { refsIn } from './watched-items.ts';
import { DIRECT_SOURCE } from './direct-jobs.ts';

/** What a job the gate would auto-accept does: `wait` in the room (the default), or `auto-launch` onto the queue as before. */
export type RoomDisposition = 'wait' | 'auto-launch';
export const ROOM_DISPOSITIONS: readonly RoomDisposition[] = ['wait', 'auto-launch'];

/** Where an override applies: a repository's owner, a repository (`owner/name`), or a job source by its name. */
export type RoomScope = 'org' | 'repo' | 'source';
export const ROOM_SCOPES: readonly RoomScope[] = ['org', 'repo', 'source'];

/** What an override sets; absent: what the wider scope says. */
export interface RoomOverride {
  scope: RoomScope;
  name: string;
  disposition?: RoomDisposition;
  waitLabels?: string[];
  hotLabels?: string[];
}

/** A user's waiting room. `dependencyHolds`: whether an open dependency holds a job. */
export interface WaitingRoomSettings {
  disposition: RoomDisposition;
  waitLabels: string[];
  hotLabels: string[];
  dependencyHolds: boolean;
  overrides: RoomOverride[];
}

export const DEFAULT_WAITING_ROOM: WaitingRoomSettings = {
  disposition: 'wait', waitLabels: ['hopper:wait', 'wait'], hotLabels: ['hopper:hot', 'hot'], dependencyHolds: true, overrides: [],
};

/**
 * An issue a job depends on, as its text named it at intake (`Depends on #N`, `Blocked by owner/repo#N`, a link), and what
 * the sync read of it last: `open`, `ended` (the issue closed or the pull request merged or closed), or `not_found`.
 */
export interface RoomDependency { repo: string; number: number; url: string; state: 'open' | 'ended' | 'not_found' }

/** Why a job waits in the room. `on`: the dependencies that hold it (`owner/repo#N`). */
export interface RoomHold { kind: 'held' | 'wait-tag' | 'flagged' | 'blocked' | 'default'; reason: string; on?: string[] }

/** What a job keeps of the waiting room (issue #3025). */
export interface JobRoomFields {
  /** The issues its item's text said it depends on at intake, and what the sync read of each last. Absent: none. */
  dependsOn?: RoomDependency[];
  /** A person held it in the room (`hopper waiting hold`); a Release ends it. */
  roomHeld?: true;
  /** Why the room holds it, as the engine judged last; absent while nothing does. */
  roomReason?: string;
  /** Its place in the room order a person set (0 first, part 2); a release ends it. Absent: after the ordered jobs. */
  roomRank?: number;
}

/** One job in the room, as the waiting room read (`GET /api/waiting-room`) shows it. `ready`: nothing but the default, a tag or a person holds it. `roomRank`: its place in the room order. */
export interface RoomEntry {
  jobId: JobId; title?: string; url?: string; repo?: string; number?: number; source?: string; priority: number; queuedAt: string;
  kind: RoomHold['kind'] | 'review'; reason: string; ready: boolean; on: string[]; dependsOn: RoomDependency[]; roomRank?: number;
}

/** The waiting room read: its settings, the default ones, the queue gate's mode and each job in the room. */
export interface WaitingRoomView { settings: WaitingRoomSettings; defaults: WaitingRoomSettings; gate: QueueGateMode; jobs: RoomEntry[] }

type RoomJob = Pick<Job, 'id' | 'source' | 'dependsOn' | 'roomHeld'> & { spec?: Pick<Job['spec'], 'tend'> };

const LINE = /\b(?:depends\s+on|blocked\s+by)\b:?([^\n]*)/gi;
const BARE = /(?<![\w/#-])#(\d+)\b/g;
const refKey = (repo: string, number: number): string => `${repo.toLowerCase()}#${number}`;
export const dependencyName = (d: Pick<RoomDependency, 'repo' | 'number'>): string => `${d.repo}#${d.number}`;

/** Where `rest` names `repo`'s issue `number`: as `owner/name#N`, `name#N` or a link. */
function placeOf(rest: string, repo: string, number: number): number {
  const text = rest.toLowerCase();
  const [owner, name] = repo.toLowerCase().split('/');
  const at = [`${owner}/${name}#${number}`, `${name}#${number}`, `${owner}/${name}/issues/${number}`, `${owner}/${name}/pull/${number}`].map((n) => text.indexOf(n)).filter((i) => i >= 0);
  return at.length ? Math.min(...at) : rest.length;
}

/** The issues `body` says its item depends on, in the order it names them; never the item itself. */
export function dependenciesIn(body: string, ownRepo: string | undefined, ownNumber: number | undefined): RoomDependency[] {
  const found: { at: number; repo: string; number: number }[] = [];
  for (const line of body.matchAll(LINE)) {
    const rest = line[1]!;
    const base = line.index;
    for (const r of refsIn(rest, ownRepo)) if (r.kind === 'issue') found.push({ at: base + placeOf(rest, r.repo, r.number), repo: r.repo, number: r.number });
    if (ownRepo) for (const m of rest.matchAll(BARE)) found.push({ at: base + m.index, repo: ownRepo, number: Number(m[1]) });
  }
  const seen = new Set(ownRepo && ownNumber !== undefined ? [refKey(ownRepo, ownNumber)] : []);
  return found.sort((a, b) => a.at - b.at).filter((f) => !seen.has(refKey(f.repo, f.number)) && seen.add(refKey(f.repo, f.number)))
    .map((f) => ({ repo: f.repo, number: f.number, url: `https://github.com/${f.repo}/issues/${f.number}`, state: 'open' as const }));
}

/** The settings that apply to `job`: the user's, then its organisation's override, its repository's, its source's. */
export function effectiveRoom(s: WaitingRoomSettings, job: Pick<Job, 'source'>): Pick<WaitingRoomSettings, 'disposition' | 'waitLabels' | 'hotLabels' | 'dependencyHolds'> {
  const repo = job.source?.repo?.toLowerCase();
  const names: Record<RoomScope, string | undefined> = { org: repo?.split('/')[0], repo, source: job.source?.source.toLowerCase() };
  let out = { disposition: s.disposition, waitLabels: s.waitLabels, hotLabels: s.hotLabels, dependencyHolds: s.dependencyHolds };
  for (const scope of ROOM_SCOPES) {
    const o = s.overrides.find((x) => x.scope === scope && x.name.toLowerCase() === names[scope]);
    if (o) out = { ...out, ...(o.disposition ? { disposition: o.disposition } : {}), ...(o.waitLabels ? { waitLabels: o.waitLabels } : {}), ...(o.hotLabels ? { hotLabels: o.hotLabels } : {}) };
  }
  return out;
}

/** The first of `job`'s labels that `names` holds, as the job carries it. */
const labelIn = (job: Pick<Job, 'source'>, names: readonly string[]): string | undefined => {
  const wanted = new Set(names.map((n) => n.toLowerCase()));
  return job.source?.labels?.find((l) => wanted.has(l.toLowerCase()));
};

/** The wait tag `job` carries, as it carries it, or undefined. */
export const waitTagOf = (job: Pick<Job, 'source'>, s: WaitingRoomSettings): string | undefined => labelIn(job, effectiveRoom(s, job).waitLabels);

/**
 * The label change on `job`'s issue that keeps a person's hold or release in step on it (part 3, sent through the GitHub
 * outbox): a hold adds the first wait label name, unless the job carries a wait tag; a release removes each wait tag the
 * job carries, and the label a hold of it added, which a sync may not have read yet.
 */
export function roomLabelChange(job: Pick<Job, 'source' | 'roomHeld'>, s: WaitingRoomSettings, act: 'hold' | 'release'): { add: string[]; remove: string[] } {
  const names = effectiveRoom(s, job).waitLabels;
  if (act === 'hold') return { add: waitTagOf(job, s) || !names[0] ? [] : [names[0]], remove: [] };
  const wanted = new Set(names.map((n) => n.toLowerCase()));
  const carried = (job.source?.labels ?? []).filter((l) => wanted.has(l.toLowerCase()));
  const added = job.roomHeld && names[0] && !carried.some((l) => l.toLowerCase() === names[0]!.toLowerCase()) ? [names[0]] : [];
  return { add: [], remove: [...carried, ...added] };
}

/** Why `job` waits in the room, or undefined: it may go on. `cycles`: the waiting jobs whose dependencies make a cycle. */
export function roomHoldOf(job: RoomJob, s: WaitingRoomSettings, cycles: ReadonlySet<string> = new Set()): RoomHold | undefined {
  if (job.roomHeld) return { kind: 'held', reason: 'waiting room: held by a person' };
  // Tending (issue #967) fixes a pull request that is open already: it never waits in the room.
  if (job.spec?.tend) return undefined;
  const room = effectiveRoom(s, job);
  const hot = labelIn(job, room.hotLabels);
  const wait = labelIn(job, room.waitLabels);
  if (wait) return { kind: 'wait-tag', reason: `waiting room: tagged ${wait}${hot ? ` (it wins over ${hot})` : ''}` };
  const deps = room.dependencyHolds ? job.dependsOn ?? [] : [];
  const missing = deps.filter((d) => d.state === 'not_found').map(dependencyName);
  if (missing.length) return { kind: 'flagged', reason: `waiting room: flagged for a person: ${missing.join(', ')} cannot be read`, on: missing };
  const open = deps.filter((d) => d.state === 'open').map(dependencyName);
  if (open.length && cycles.has(job.id)) return { kind: 'flagged', reason: 'waiting room: flagged for a person: its dependencies make a cycle', on: open };
  if (open.length) return { kind: 'blocked', reason: `waiting room: blocked on ${open.join(', ')}`, on: open };
  // A direct job is a person's own submission (issue #901): it waits only for a tag, a dependency or a person.
  if (hot || room.disposition === 'auto-launch' || job.source?.source === DIRECT_SOURCE) return undefined;
  return { kind: 'default', reason: 'waiting room: the default is to wait; release it, or tag it hopper:hot' };
}

/** The waiting jobs on a cycle of open dependencies among `jobs` (a job's issue named by another's dependency). */
export function dependencyCycles(jobs: readonly RoomJob[]): Set<string> {
  const byIssue = new Map<string, RoomJob>();
  for (const j of jobs) if (j.source?.repo && j.source.number !== undefined) byIssue.set(refKey(j.source.repo, j.source.number), j);
  const next = (j: RoomJob): string[] => (j.dependsOn ?? []).filter((d) => d.state === 'open').map((d) => byIssue.get(refKey(d.repo, d.number))?.id).filter((id): id is string => id !== undefined);
  const byId = new Map(jobs.map((j) => [j.id, j]));
  const onCycle = new Set<string>();
  // A job is on a cycle when it reaches itself.
  for (const start of jobs) {
    const seen = new Set<string>();
    const stack = next(start);
    while (stack.length) {
      const id = stack.pop()!;
      if (id === start.id) { onCycle.add(start.id); break; }
      if (seen.has(id)) continue;
      seen.add(id);
      stack.push(...next(byId.get(id)!));
    }
  }
  return onCycle;
}

/** What is wrong with settings a person sends, or undefined. */
export function waitingRoomProblem(s: WaitingRoomSettings): string | undefined {
  const labels = [...s.waitLabels, ...s.hotLabels, ...s.overrides.flatMap((o) => [...(o.waitLabels ?? []), ...(o.hotLabels ?? [])])];
  const bad = labels.find((l) => l.trim() !== l || l === '');
  if (bad !== undefined) return `a label has no spaces at its ends and is not empty: "${bad}"`;
  const seen = new Set<string>();
  for (const o of s.overrides) {
    const key = `${o.scope} ${o.name.toLowerCase()}`;
    if (seen.has(key)) return `${key} has two overrides`;
    seen.add(key);
  }
  return undefined;
}
