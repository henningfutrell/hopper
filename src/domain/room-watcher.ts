// The waiting room watcher (issue #3026, design.md "The waiting room watcher"): the agent that gardens the waiting room in
// short runs. A run proposes watcher acts — promote a job, reorder the room, link a dependency, flag or hold a job, or skip
// one —; the hopper judges each against the watcher's autonomy level and the room, applies it, keeps it as a suggestion a
// person confirms, or skips it, and keeps every act in the watcher trail. Its settings, the levels, and that judgment. Pure.
import type { RoomHold, RoomScope } from './waiting-room.ts';
import { ROOM_SCOPES } from './waiting-room.ts';

/** How much the watcher may do. Each level holds the ones before it. */
export type WatcherLevel = 'off' | 'advisory' | 'auto-promote' | 'auto-reorder';
export const WATCHER_LEVELS: readonly WatcherLevel[] = ['off', 'advisory', 'auto-promote', 'auto-reorder'];
const rank = (l: WatcherLevel): number => WATCHER_LEVELS.indexOf(l);

/** A level for an organisation (a repository's owner), a repository (`owner/name`) or a job source by its name. */
export interface WatcherOverride { scope: RoomScope; name: string; level: WatcherLevel }

/** The hours the watcher applies no promotion (`HH:MM` to `HH:MM`, UTC; past midnight when `to` is before `from`). */
export interface QuietHours { from: string; to: string }

/**
 * A user's waiting room watcher. `sources`: the job sources it gardens (empty: every source). `harness` and `model`: what its
 * runs use (absent: the routing's choice). No timer starts a run (issue #3374): a setting kept before it may still hold
 * `sweepMinutes`, which the store drops on read.
 */
export interface RoomWatcherSettings {
  level: WatcherLevel;
  overrides: WatcherOverride[];
  sources: string[];
  harness?: string;
  model?: string;
  quietHours?: QuietHours;
}

export const DEFAULT_ROOM_WATCHER: RoomWatcherSettings = { level: 'auto-promote', overrides: [], sources: [] };

/** What a run proposes. A join (issue #3164 part 2): a job joins another job's work, so related triggers are one work item. */
export type WatcherActKind = 'promote' | 'reorder' | 'link' | 'flag' | 'hold' | 'join' | 'skip';
export const WATCHER_ACT_KINDS: readonly WatcherActKind[] = ['promote', 'reorder', 'link', 'flag', 'hold', 'join', 'skip'];

/**
 * What started a run: an event that changed what the watcher reads (its type in `event`), a change of what it reads with no
 * such event (`change`, issue #3374), or a person who sent one. `sweep`: the timer of a build before issue #3374, on the
 * runs and acts it kept; nothing starts one now.
 */
export type WatcherTrigger = 'event' | 'change' | 'person' | 'sweep';
export const WATCHER_TRIGGERS: readonly WatcherTrigger[] = ['event', 'change', 'person', 'sweep'];

/** One act a run proposes. `jobIds`: the room order of a reorder. `dependency`: `owner/name#N`, a link's. `into`: the job a join's job joins. */
export interface WatcherActInput { kind: WatcherActKind; reason: string; jobId?: string; jobIds?: string[]; dependency?: string; into?: string }

/** What the hopper did with an act: applied it, kept it for a person to confirm, or skipped it (`why`). */
export type WatcherOutcome = 'applied' | 'suggested' | 'skipped';

/** A person's answer to an act later: `confirmed` (a suggestion is then applied) or `undone` (an applied act is reverted, a suggestion dropped). */
export interface WatcherSettled { how: 'confirmed' | 'undone'; by: string; at: string }

/**
 * An act in the watcher trail. `previousRanks`: the room order a reorder replaced, for its undo. `runJobId`: the job of the
 * watcher run that proposed it (issue #3320: the acted-on job's transcript archive lists that run).
 */
export interface WatcherAct extends WatcherActInput {
  id: string; runId: string; runJobId?: string; at: string; trigger: WatcherTrigger; event?: string; level: WatcherLevel;
  outcome: WatcherOutcome; why?: string; previousRanks?: Record<string, number>; settled?: WatcherSettled;
}

/** The level that applies to a job of `source`: the user's, then its organisation's override, its repository's, its source's. */
export function watcherLevelOf(s: RoomWatcherSettings, source: { repo?: string; source?: string } | undefined): WatcherLevel {
  const repo = source?.repo?.toLowerCase();
  const names: Record<RoomScope, string | undefined> = { org: repo?.split('/')[0], repo, source: source?.source?.toLowerCase() };
  let level = s.level;
  for (const scope of ROOM_SCOPES) {
    const o = s.overrides.find((x) => x.scope === scope && x.name.toLowerCase() === names[scope]);
    if (o) level = o.level;
  }
  return level;
}

/** Whether the watcher gardens a job of `source`: its level is not off, and its source is one it gardens. */
export function gardens(s: RoomWatcherSettings, source: { repo?: string; source?: string } | undefined): boolean {
  if (watcherLevelOf(s, source) === 'off') return false;
  return s.sources.length === 0 || s.sources.some((n) => n.toLowerCase() === source?.source?.toLowerCase());
}

const minutes = (hhmm: string): number => Number(hhmm.slice(0, 2)) * 60 + Number(hhmm.slice(3, 5));

/** Whether `now` is in the quiet hours. */
export function inQuietHours(q: QuietHours | undefined, now: Date): boolean {
  if (!q) return false;
  const at = now.getUTCHours() * 60 + now.getUTCMinutes();
  const from = minutes(q.from), to = minutes(q.to);
  return from <= to ? at >= from && at < to : at >= from || at < to;
}

/** The least level that applies an act of `kind`: a promotion from auto-promote; a flag or a hold, which only keep work back, too; the rest at auto-reorder. */
const APPLIES_AT: Record<Exclude<WatcherActKind, 'skip'>, WatcherLevel> = { promote: 'auto-promote', flag: 'auto-promote', hold: 'auto-promote', reorder: 'auto-reorder', link: 'auto-reorder', join: 'auto-reorder' };

/**
 * What the hopper does with an act at `level`, the room as it is: `skipped` with why when the act cannot apply — a promotion of
 * a job anything but the default disposition holds (a wait tag, a flag, a dependency, a person's hold, the queue gate) —,
 * `suggested` when the level or the quiet hours do not let it apply, else `applied`. A skip act is kept as skipped.
 */
export function judgeAct(kind: WatcherActKind, level: WatcherLevel, o: { hold?: Pick<RoomHold, 'kind' | 'reason'> | 'review'; quiet: boolean }): { outcome: WatcherOutcome; why?: string } {
  if (kind === 'skip') return { outcome: 'skipped', why: 'the watcher skipped it' };
  if (level === 'off') return { outcome: 'skipped', why: 'the watcher is off for it' };
  if (kind === 'promote') {
    if (o.hold === 'review') return { outcome: 'skipped', why: 'the queue gate holds it for a person to review' };
    if (o.hold && o.hold.kind !== 'default') return { outcome: 'skipped', why: `the watcher never promotes it: ${o.hold.reason}` };
  }
  if (rank(level) < rank(APPLIES_AT[kind])) return { outcome: 'suggested', why: `${level} only suggests it` };
  if (kind === 'promote' && o.quiet) return { outcome: 'suggested', why: 'quiet hours: the watcher promotes nothing now' };
  return { outcome: 'applied' };
}

/** The least of `levels`: a room-wide act applies only as far as every job it names allows. */
export const leastLevel = (levels: readonly WatcherLevel[]): WatcherLevel => levels.reduce<WatcherLevel>((a, b) => (rank(b) < rank(a) ? b : a), 'auto-reorder');

const HHMM = /^([01]\d|2[0-3]):[0-5]\d$/;
const REF = /^[\w.-]+\/[\w.-]+#\d+$/;

/** `owner/name` and `N` of a dependency `owner/name#N`, or undefined. */
export function parseDependency(ref: string): { repo: string; number: number } | undefined {
  if (!REF.test(ref)) return undefined;
  const at = ref.lastIndexOf('#');
  return { repo: ref.slice(0, at), number: Number(ref.slice(at + 1)) };
}

/** What is wrong with an act a run sends, or undefined. */
export function watcherActProblem(a: WatcherActInput): string | undefined {
  if (a.reason.trim() === '') return 'an act has a reason';
  if (a.kind === 'reorder') return a.jobIds?.length ? undefined : 'a reorder names its jobs in jobIds';
  if (!a.jobId) return `a ${a.kind} names its job in jobId`;
  if (a.kind === 'link' && !parseDependency(a.dependency ?? '')) return 'a link names its dependency as owner/name#N';
  if (a.kind === 'join' && !a.into) return 'a join names the job it joins in into';
  if (a.kind === 'join' && a.into === a.jobId) return 'a job does not join itself';
  return undefined;
}

/** What is wrong with settings a person sends, or undefined. */
export function roomWatcherProblem(s: RoomWatcherSettings): string | undefined {
  if (s.quietHours && (!HHMM.test(s.quietHours.from) || !HHMM.test(s.quietHours.to))) return 'quiet hours are HH:MM to HH:MM';
  if (s.quietHours && s.quietHours.from === s.quietHours.to) return 'quiet hours start and end at different times';
  const seen = new Set<string>();
  for (const o of s.overrides) {
    const key = `${o.scope} ${o.name.toLowerCase()}`;
    if (seen.has(key)) return `${key} has two overrides`;
    seen.add(key);
  }
  return undefined;
}

/** The watcher trail (tenant migration 115): one row per act. */
export interface WatcherActRepository {
  /** Keeps a new act, or the act again with its new outcome or answer. */
  keep(act: WatcherAct): void;
  get(id: string): WatcherAct | undefined;
  /** Newest first: every act, or those that name `jobId` (its own, or a reorder's); at most `limit` (default 100). */
  list(q?: { jobId?: string; limit?: number }): WatcherAct[];
}

/**
 * One watcher run on the room log (part 3): its job, when it started and on what, how many jobs the room and the work held
 * then, and its end, absent while it is at work. Read from the run's two events. `fingerprint`: the digest of what it read;
 * `changed`: what changed in it since the last run (issue #3374); both absent on a run of a build before it.
 */
export interface WatcherRunView {
  jobId: string; startedAt: string; trigger: WatcherTrigger; event?: string; room: number; atWork: number; fingerprint?: string; changed?: string[];
  ended?: { at: string; outcome: 'recorded' | 'unread' | 'failed'; acts: number; dropped: number; error?: string };
}

/**
 * The runs the watcher skipped because nothing it reads changed (issue #3374): since the last run started, and in the last
 * 24 hours.
 */
export interface WatcherSkips { sinceLastRun: number; lastDay: number }

/**
 * The watcher's pace in the last hour (issue #3580): `checks`, the routine checks the hopper made itself on a change; `runs`,
 * the agent runs it started (each a helper run's job and one agent call).
 */
export interface WatcherPace { checks: number; runs: number }

/**
 * The watcher read (`GET /api/waiting-room/watcher`): its settings, the default ones, its trail and its runs, newest first,
 * the runs it skipped, and its pace in the last hour.
 */
export interface RoomWatcherView { settings: RoomWatcherSettings; defaults: RoomWatcherSettings; acts: WatcherAct[]; runs: WatcherRunView[]; skipped: WatcherSkips; pace: WatcherPace }
