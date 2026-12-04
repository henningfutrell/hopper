// The wake-on-change monitors' settings as the UI shows them (issue #3175 part 7), in Settings → Monitors: the setting for all
// the user's work as a form, and each scope of its own — a job source, an org or a repository — as a text line:
// `repo octo/tools off:deployment every:10 deadline:6 bound:end`. Part 8: each kind's changes that wake a job, as
// `wake:pull_request=review,checks_failed` (`wake:issue=`: only its end). Part 9: `signals:on` or `signals:off`, whether a
// change that wakes a job is kept as a Signal. Pure.
import type { EffectiveMonitors, MonitorBoundAction, MonitorSet, MonitorSettings } from '../../../src/domain/monitor-settings.ts';
import type { MonitorSource } from '../../../src/domain/monitors.ts';
import { CHANGE_KINDS, MONITOR_CHANGES, type ChangeKind } from '../../../src/domain/monitor-changes.ts';

/** `GET /api/monitor-settings` and the answer of its POST. */
export interface MonitorSettingsView { settings: MonitorSettings; effective: EffectiveMonitors }

/** Whether `v` is that answer: a fake answers `{}` for a route it does not know. */
export const isMonitorSettingsView = (v: unknown): v is MonitorSettingsView =>
  typeof v === 'object' && v !== null && typeof (v as MonitorSettingsView).settings?.repos === 'object' && typeof (v as MonitorSettingsView).effective?.kinds === 'object';

export const MONITOR_KIND_LABEL: Record<MonitorSource, string> = {
  pull_request: 'Pull requests (on: pr <N> change)', issue: 'Issues (on: issue <N> change)', branch: 'A branch\'s checks (on: branch <name>)',
  deployment: 'Deployments (on: deployment <environment>)', signal: 'Signals (on: signal <kind>:<ref>)',
};

/** What each change key means, for a person (part 8). */
export const MONITOR_CHANGE_TEXT: Record<ChangeKind, Record<string, string>> = {
  pull_request: { review: 'a new review', checks_passed: 'checks passed', checks_failed: 'checks failed', commits: 'new commits', conflicts: 'merge conflicts', draft: 'made a draft', ready: 'ready for review' },
  issue: { comment: 'a new comment', labels: 'labels changed', assigned: 'assigned', edited: 'title or body edited' },
  branch: { checks_passed: 'checks passed', checks_failed: 'checks failed' },
  deployment: { started: 'a new deployment', in_progress: 'in progress', succeeded: 'succeeded', failed: 'failed', inactive: 'inactive', other: 'another status' },
};

export const MONITOR_BOUND_TEXT: Record<MonitorBoundAction, string> = {
  overdue: 'Overdue: tell a person once, and keep the job parked',
  end: 'End the wait: wake the job to decide',
  park: 'Stay parked: no notice; only a change or a person ends the wait',
};

/** Part 9: what the setting `signals` does, for a person. */
export const MONITOR_SIGNALS_TEXT = 'Each change that wakes a job is kept as a Signal.';

export const MONITORS_NOTE = 'A wake-on-change monitor keeps a waiting job parked until what it watches changes in a way that matters. It is not the turn watcher of a running job, and not the component watchers. A kind that is off makes its wait the one it was before: a pull request\'s or an issue\'s end, else a look again at the job\'s check-in. A change applies at the next check, with no restart.';

const SCOPE_WORDS = { org: 'orgs', repo: 'repos', source: 'sources' } as const;
type ScopeWord = keyof typeof SCOPE_WORDS;
const KINDS = Object.keys(MONITOR_KIND_LABEL) as MonitorSource[];
const BOUNDS = Object.keys(MONITOR_BOUND_TEXT) as MonitorBoundAction[];

/** One scope's set as the words after its name. */
export function setWords(set: MonitorSet): string {
  const words = KINDS.flatMap((k) => (set.kinds?.[k] === undefined ? [] : [`${set.kinds[k] ? 'on' : 'off'}:${k}`]));
  if (set.everyMinutes !== undefined) words.push(`every:${set.everyMinutes}`);
  if (set.deadlineHours !== undefined) words.push(`deadline:${set.deadlineHours}`);
  if (set.atBound) words.push(`bound:${set.atBound}`);
  for (const k of CHANGE_KINDS) if (set.changes?.[k]) words.push(`wake:${k}=${set.changes[k].join(',')}`);
  if (set.signals !== undefined) words.push(`signals:${set.signals ? 'on' : 'off'}`);
  return words.join(' ');
}

/** The scopes of their own as text, a line each: sources, then orgs, then repositories. */
export function formatScopes(s: MonitorSettings): string {
  const lines: string[] = [];
  for (const word of ['source', 'org', 'repo'] as const) {
    for (const [name, set] of Object.entries(s[SCOPE_WORDS[word]]).sort(([a], [b]) => a.localeCompare(b))) lines.push(`${word} ${name} ${setWords(set)}`);
  }
  return lines.join('\n');
}

const wholeIn = (text: string, min: number, max: number): number | undefined => {
  const n = /^\d+$/.test(text) ? Number(text) : NaN;
  return n >= min && n <= max ? n : undefined;
};

/** The text's scopes, or the first line it cannot read and why. */
export function parseScopes(text: string): Pick<MonitorSettings, 'orgs' | 'repos' | 'sources'> | { error: string } {
  const out: Pick<MonitorSettings, 'orgs' | 'repos' | 'sources'> = { orgs: {}, repos: {}, sources: {} };
  for (const [i, raw] of text.split('\n').entries()) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    const [word, name, ...rest] = line.split(/\s+/);
    const bad = (why: string) => ({ error: `Line ${i + 1}: ${why}` });
    if (!(word! in SCOPE_WORDS) || !name) return bad('start with org, repo or source, then its name');
    if (word === 'repo' && !/^[\w.-]+\/[\w.-]+$/.test(name)) return bad('a repository is owner/name');
    const set: MonitorSet = {};
    for (const w of rest) {
      const [key, value = ''] = w.split(':');
      if (key === 'wake' && /^\w+=/.test(value) && (CHANGE_KINDS as string[]).includes(value.split('=')[0]!)) {
        const [kind, list = ''] = value.split('=') as [ChangeKind, string?];
        const named = list.split(',').filter(Boolean);
        const unknown = named.find((c) => !(MONITOR_CHANGES[kind] as readonly string[]).includes(c));
        if (unknown) return bad(`"${unknown}" is no change of ${kind}; its changes are ${MONITOR_CHANGES[kind].join(', ')}`);
        set.changes = { ...set.changes, [kind]: named };
        continue;
      }
      if ((key === 'on' || key === 'off') && (KINDS as string[]).includes(value)) set.kinds = { ...set.kinds, [value]: key === 'on' };
      else if (key === 'every' && wholeIn(value, 1, 1440) !== undefined) set.everyMinutes = wholeIn(value, 1, 1440)!;
      else if (key === 'deadline' && wholeIn(value, 1, 168) !== undefined) set.deadlineHours = wholeIn(value, 1, 168)!;
      else if (key === 'bound' && (BOUNDS as string[]).includes(value)) set.atBound = value as MonitorBoundAction;
      else if (key === 'signals' && (value === 'on' || value === 'off')) set.signals = value === 'on';
      else return bad(`"${w}" is not on:<kind>, off:<kind>, every:<1-1440>, deadline:<1-168>, bound:<overdue|end|park>, wake:<kind>=<changes> or signals:<on|off>`);
    }
    out[SCOPE_WORDS[word as ScopeWord]][name] = set;
  }
  return out;
}

/** What applies to all the user's work, in one line. */
export function monitorsSummary(e: EffectiveMonitors): string {
  const off = KINDS.filter((k) => !e.kinds[k].on);
  const every = e.maxEveryMs.ms === undefined ? 'each kind\'s own interval (at most 30 minutes, 5 for a Signal)' : `at most ${Math.round(e.maxEveryMs.ms / 60_000)} minutes apart`;
  const some = CHANGE_KINDS.filter((k) => e.changes[k].wakeOn.length < MONITOR_CHANGES[k].length).map((k) => `${k} (${e.changes[k].wakeOn.join(', ') || 'its end only'})`);
  const head = `${off.length === 0 ? 'Every kind on' : `Off: ${off.join(', ')}`}; checked ${every}; deadline ${Math.round(e.deadlineMs.ms / 3600_000)} hours, then ${e.atBound.action === 'overdue' ? 'overdue' : e.atBound.action === 'end' ? 'the wait ends' : 'stay parked'}.`;
  const body = some.length === 0 ? head : `${head} Wakes on some changes only: ${some.join('; ')}.`;
  return e.signals.on ? `${body} ${MONITOR_SIGNALS_TEXT}` : body;
}
