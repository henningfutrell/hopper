// The waiting room watcher in the UI (issue #3026 part 3, design.md "The waiting room watcher"): an act and a run in plain
// words, which answers an act still takes, the acts that name one job, the room log, and the watcher's settings form. Pure.
import type { RoomWatcherSettings, WatcherAct, WatcherActKind, WatcherLevel, WatcherOverride, WatcherPace, WatcherRunView, WatcherSkips } from '../../../src/domain/room-watcher.ts';
import type { RoomScope } from '../../../src/domain/waiting-room.ts';
import { labelsOf } from './waiting-room.ts';

/** Each act's words. A Record of every kind, so one added in the daemon and not here fails the UI typecheck. */
export const ACT_KIND_TEXT: Record<WatcherActKind, string> = {
  promote: 'promote onto the queue', reorder: 'reorder the room', link: 'link a dependency', flag: 'flag for a person', hold: 'hold in the room', join: 'join into job', skip: 'skip',
};

/** What each level lets the watcher do, for the settings form. */
export const LEVEL_TEXT: Record<WatcherLevel, string> = {
  off: 'no watcher runs', advisory: 'it only suggests; a person confirms each act',
  'auto-promote': 'it also promotes ready jobs, and flags and holds jobs', 'auto-reorder': 'it also reorders the room, links dependencies and joins related jobs',
};

/** An act in one line: what the hopper did with it, what it is, why it was skipped, and a person's answer. */
export function actText(a: WatcherAct): string {
  const what = `${a.outcome}: ${ACT_KIND_TEXT[a.kind]}${a.kind === 'link' && a.dependency ? ` on ${a.dependency}` : ''}${a.kind === 'join' && a.into ? ` ${a.into}` : ''}`;
  const why = a.outcome === 'skipped' && a.why && a.kind !== 'skip' ? ` (${a.why})` : '';
  const settled = a.settled ? ` · ${a.settled.how} by ${a.settled.by}` : '';
  return what + why + settled;
}

/** Which answers an act still takes: Confirm and Undo while no person answered it, never for a skipped act. */
export const actAnswers = (a: WatcherAct): { confirm: boolean; undo: boolean } => {
  const open = !a.settled && a.outcome !== 'skipped';
  return { confirm: open, undo: open };
};

/** The acts that name `jobId`, its own or a reorder that lists it, in the order given. */
export const actsOfJob = (acts: readonly WatcherAct[], jobId: string): WatcherAct[] => acts.filter((a) => a.jobId === jobId || a.jobIds?.includes(jobId));

const ON: Record<WatcherRunView['trigger'], string> = { event: 'an event', change: 'a change', person: 'a person', sweep: 'the old timer' };

/** A run in one line: what started it, what changed (issue #3374), the room it saw, and how it ended. */
export function runText(r: WatcherRunView): string {
  const on = `${ON[r.trigger]}${r.trigger === 'event' && r.event ? ` (${r.event})` : ''}`;
  const e = r.ended;
  const end = !e ? 'at work now'
    : e.outcome === 'failed' ? `failed${e.error ? `: ${e.error}` : ''}`
      : e.outcome === 'unread' ? `no act read${e.error ? `: ${e.error}` : ': its answer had no acts block'}`
        : `${e.acts} act${e.acts === 1 ? '' : 's'} kept${e.dropped ? `, ${e.dropped} line${e.dropped === 1 ? '' : 's'} dropped` : ''}`;
  const changed = r.changed?.length ? ` · changed: ${r.changed.join('; ')}` : '';
  return `run on ${on}: ${r.room} in the room, ${r.atWork} at work${changed} · ${end}`;
}

/** The runs the watcher skipped (issue #3374) in one line, or undefined when it skipped none in the last day. */
export function skipText(s: WatcherSkips | undefined): string | undefined {
  if (!s || s.lastDay === 0) return undefined;
  const runs = (n: number): string => `${n} run${n === 1 ? '' : 's'}`;
  return `${runs(s.sinceLastRun)} skipped since the last run, ${runs(s.lastDay)} in the last 24 hours: nothing the watcher reads changed.`;
}

/** The watcher's pace in the last hour (issue #3580) in one line: its routine checks and its agent runs. */
export function paceText(p: WatcherPace | undefined): string | undefined {
  if (!p) return undefined;
  const n = (k: number, word: string): string => `${k} ${word}${k === 1 ? '' : 's'}`;
  return `Last hour: ${n(p.checks, 'routine check')}, ${n(p.runs, 'agent run')}.`;
}

export type LogEntry = { kind: 'act'; at: string; act: WatcherAct } | { kind: 'run'; at: string; run: WatcherRunView };

/** The room log: the acts and the runs (at their start), newest first, at most `limit`. An act goes before a run of the same time. */
export function roomLog(acts: readonly WatcherAct[], runs: readonly WatcherRunView[], limit: number): LogEntry[] {
  const all: LogEntry[] = [...acts.map((act) => ({ kind: 'act' as const, at: act.at, act })), ...runs.map((run) => ({ kind: 'run' as const, at: run.startedAt, run }))];
  return all.map((e, i) => ({ e, i })).sort((x, y) => y.e.at.localeCompare(x.e.at) || x.i - y.i).slice(0, limit).map((x) => x.e);
}

/** The watcher's settings form as a person edits it: numbers, lists and times as text. */
export interface WatcherDraft {
  level: WatcherLevel; overrides: { scope: RoomScope; name: string; level: WatcherLevel }[];
  sources: string; harness: string; model: string; quietFrom: string; quietTo: string;
}

export const watcherDraftOf = (s: RoomWatcherSettings): WatcherDraft => ({
  level: s.level, overrides: s.overrides.map((o) => ({ ...o })), sources: s.sources.join(', '),
  harness: s.harness ?? '', model: s.model ?? '', quietFrom: s.quietHours?.from ?? '', quietTo: s.quietHours?.to ?? '',
});

const HHMM = /^([01]\d|2[0-3]):[0-5]\d$/;

/** The settings a draft sends, or what is wrong with it. An empty harness, model or quiet hours is not set. */
export function watcherSettingsOf(d: WatcherDraft): { ok: true; settings: RoomWatcherSettings } | { ok: false; error: string } {
  const overrides: WatcherOverride[] = [];
  const seen = new Set<string>();
  for (const o of d.overrides) {
    const name = o.name.trim();
    if (!name) return { ok: false, error: 'Each override needs a name: an organisation, a repository (owner/name) or a job source.' };
    const key = `${o.scope}:${name.toLowerCase()}`;
    if (seen.has(key)) return { ok: false, error: `Two overrides for the ${o.scope} ${name}.` };
    seen.add(key);
    overrides.push({ scope: o.scope, name, level: o.level });
  }
  const from = d.quietFrom.trim(), to = d.quietTo.trim();
  if ((from || to) && !(HHMM.test(from) && HHMM.test(to))) return { ok: false, error: 'Quiet hours need a start and an end, as HH:MM.' };
  if (from && from === to) return { ok: false, error: 'Quiet hours start and end at different times.' };
  const harness = d.harness.trim(), model = d.model.trim();
  return {
    ok: true,
    settings: { level: d.level, overrides, sources: labelsOf(d.sources), ...(harness ? { harness } : {}), ...(model ? { model } : {}), ...(from ? { quietHours: { from, to } } : {}) },
  };
}

/** The levels in their order, least first: each does all that the ones before it do. */
export const WATCHER_LEVELS = Object.keys(LEVEL_TEXT) as WatcherLevel[];
