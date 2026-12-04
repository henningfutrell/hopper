// The settings of the wake-on-change monitors (issue #3175 part 7, design.md "Wake-on-change monitors"). Pure. Each monitor
// kind on or off, how often a monitor is checked at most, its deadline and what the hopper does at it — each the user's to set
// for all their work, a job source, an org or a repository. When never set, every kind is on and the bound is as before
// (a day, then overdue once): a hopper with no setting runs its monitors as parts 1 to 6 built them. A kind that is off makes
// its `on:` line the wait it was before the monitor (a pull request's or an issue's end, else a recheck at the job's check-in).
// Part 8: each kind's changes that wake a job (`changes`, keys of monitor-changes.ts); when never set, every change wakes.
// Part 9: `signals`, whether a change that wakes a job is also kept as a Signal (monitor-signals.ts); off when never set.
import type { MonitorSource } from './monitors.ts';
import { CHANGE_KINDS, MONITOR_CHANGES, type ChangeKind } from './monitor-changes.ts';
import { afterCheck, DEADLINE_MS, OVERDUE_EVERY_MS, type WaitCheck, type WaitCondition } from './wait-checks.ts';
import type { Job } from './types.ts';

/** The monitor kinds, in the order the docs and the UI name them. */
export const MONITOR_KINDS = ['pull_request', 'issue', 'branch', 'deployment', 'signal'] as const satisfies readonly MonitorSource[];

/**
 * What the hopper does when a monitor's deadline passes with no change that wakes the job. `overdue`: a person is told once
 * (`job.wait_overdue`), and the job stays parked, checked each hour. `end`: the wait ends and the job is woken to decide.
 * `park`: the job stays parked with no notice, checked as before, so only a change or a person ends the wait.
 */
export const MONITOR_BOUND_ACTIONS = ['overdue', 'end', 'park'] as const;
export type MonitorBoundAction = typeof MONITOR_BOUND_ACTIONS[number];

/** What one scope sets; a field it does not name is left to a wider scope. */
export interface MonitorSet {
  /** Each kind on (true) or off (false). */
  kinds?: Partial<Record<MonitorSource, boolean>>;
  /** The longest time between two checks, in minutes (1 to 1440). */
  everyMinutes?: number;
  /** The deadline after the wait began, in hours (1 to 168). */
  deadlineHours?: number;
  /** What the hopper does at the deadline. */
  atBound?: MonitorBoundAction;
  /** Part 8: each kind's changes that wake a job, by key (`MONITOR_CHANGES`); empty: only its end. */
  changes?: Partial<Record<ChangeKind, string[]>>;
  /** Part 9: a change that wakes a job is also kept as a Signal about what the monitor watches. */
  signals?: boolean;
}

/** The user's monitor settings: kept in the database (a settings key), set through the UI session or the API. */
export interface MonitorSettings {
  /** All the user's work. */
  all: MonitorSet;
  /** The repositories of one org: the owner part of `owner/name`, in lowercase. */
  orgs: Record<string, MonitorSet>;
  /** One repository, by `owner/name` in lowercase. */
  repos: Record<string, MonitorSet>;
  /** The jobs of one job source, by its name (`JobSourceRef.source`). */
  sources: Record<string, MonitorSet>;
}

/** The setting of a user who never set one: the defaults. */
export const NO_MONITOR_SETTINGS: MonitorSettings = { all: {}, orgs: {}, repos: {}, sources: {} };

/** Where a value came from: the scope that set it, or `default`. */
export type MonitorFrom = 'default' | 'all' | 'source' | 'org' | 'repo';

/** The monitor settings that apply to one wait. `maxEveryMs` absent: the kind's own (30 minutes, 5 for a Signal). */
export interface EffectiveMonitors {
  kinds: Record<MonitorSource, { on: boolean; from: MonitorFrom }>;
  maxEveryMs: { ms?: number; from: MonitorFrom };
  deadlineMs: { ms: number; from: MonitorFrom };
  atBound: { action: MonitorBoundAction; from: MonitorFrom };
  /** Part 8: each kind's changes that wake a job. */
  changes: Record<ChangeKind, { wakeOn: string[]; from: MonitorFrom }>;
  /** Part 9: whether a change that wakes a job is kept as a Signal. */
  signals: { on: boolean; from: MonitorFrom };
}

/** Where a setting is read: the wait's repository (`owner/name`) and the job's source, when known. */
export interface MonitorsAt { repo?: string | undefined; source?: string | undefined }

function onlySet(set: MonitorSet): MonitorSet {
  const kinds: Partial<Record<MonitorSource, boolean>> = {};
  for (const k of MONITOR_KINDS) if (typeof set.kinds?.[k] === 'boolean') kinds[k] = set.kinds[k];
  const changes: Partial<Record<ChangeKind, string[]>> = {};
  for (const k of CHANGE_KINDS) {
    const named = set.changes?.[k];
    if (Array.isArray(named)) changes[k] = (MONITOR_CHANGES[k] as readonly string[]).filter((c) => named.includes(c));
  }
  return {
    ...(Object.keys(kinds).length > 0 ? { kinds } : {}),
    ...(typeof set.everyMinutes === 'number' ? { everyMinutes: set.everyMinutes } : {}),
    ...(typeof set.deadlineHours === 'number' ? { deadlineHours: set.deadlineHours } : {}),
    ...(set.atBound && (MONITOR_BOUND_ACTIONS as readonly string[]).includes(set.atBound) ? { atBound: set.atBound } : {}),
    ...(Object.keys(changes).length > 0 ? { changes } : {}),
    ...(typeof set.signals === 'boolean' ? { signals: set.signals } : {}),
  };
}

function normalScopes(scopes: Record<string, MonitorSet>, lower: boolean): Record<string, MonitorSet> {
  const out: Record<string, MonitorSet> = {};
  for (const [name, set] of Object.entries(scopes)) {
    const kept = onlySet(set);
    if (Object.keys(kept).length > 0) out[lower ? name.toLowerCase() : name] = kept;
  }
  return out;
}

/** The setting as it is kept: orgs and repositories in lowercase, only known fields, no scope that sets nothing. */
export function normalMonitorSettings(s: MonitorSettings): MonitorSettings {
  return { all: onlySet(s.all), orgs: normalScopes(s.orgs, true), repos: normalScopes(s.repos, true), sources: normalScopes(s.sources, false) };
}

/**
 * The settings that apply to a wait of `at.repo`, of a job of `at.source`: for each value the most specific scope that sets
 * it — the repository, then its org, then the job source, then all the user's work —, else the default.
 */
export function effectiveMonitors(s: MonitorSettings, at: MonitorsAt): EffectiveMonitors {
  const repo = at.repo?.toLowerCase();
  const org = repo?.split('/')[0];
  const layers: [MonitorFrom, MonitorSet | undefined][] = [
    ['repo', repo === undefined ? undefined : s.repos[repo]],
    ['org', org === undefined ? undefined : s.orgs[org]],
    ['source', at.source === undefined ? undefined : s.sources[at.source]],
    ['all', s.all],
  ];
  const first = <T>(pick: (set: MonitorSet) => T | undefined): { value: T; from: MonitorFrom } | undefined => {
    for (const [from, set] of layers) {
      const value = set ? pick(set) : undefined;
      if (value !== undefined) return { value, from };
    }
    return undefined;
  };
  const kinds = {} as EffectiveMonitors['kinds'];
  for (const k of MONITOR_KINDS) {
    const hit = first((set) => set.kinds?.[k]);
    kinds[k] = hit ? { on: hit.value, from: hit.from } : { on: true, from: 'default' };
  }
  const changes = {} as EffectiveMonitors['changes'];
  for (const k of CHANGE_KINDS) {
    const hit = first((set) => set.changes?.[k]);
    changes[k] = hit ? { wakeOn: hit.value, from: hit.from } : { wakeOn: [...MONITOR_CHANGES[k]], from: 'default' };
  }
  const every = first((set) => set.everyMinutes), deadline = first((set) => set.deadlineHours), bound = first((set) => set.atBound);
  const signals = first((set) => set.signals);
  return {
    kinds, changes, signals: signals ? { on: signals.value, from: signals.from } : { on: false, from: 'default' },
    maxEveryMs: every ? { ms: every.value * 60_000, from: every.from } : { from: 'default' },
    deadlineMs: deadline ? { ms: deadline.value * 3600_000, from: deadline.from } : { ms: DEADLINE_MS, from: 'default' },
    atBound: bound ? { action: bound.value, from: bound.from } : { action: 'overdue', from: 'default' },
  };
}

/**
 * What a change records (`monitor_settings.changed`): how many scopes of each kind, the kinds off in any scope, and the kinds
 * that wake on some of their changes only in any scope (part 8).
 */
export function monitorSettingsCounts(s: MonitorSettings): { orgs: number; repos: number; sources: number; off: MonitorSource[]; narrowed: ChangeKind[] } {
  const sets = [s.all, ...Object.values(s.orgs), ...Object.values(s.repos), ...Object.values(s.sources)];
  return {
    orgs: Object.keys(s.orgs).length, repos: Object.keys(s.repos).length, sources: Object.keys(s.sources).length,
    off: MONITOR_KINDS.filter((k) => sets.some((set) => set.kinds?.[k] === false)),
    narrowed: CHANGE_KINDS.filter((k) => sets.some((set) => set.changes?.[k] !== undefined && set.changes[k].length < MONITOR_CHANGES[k].length)),
  };
}

/** The monitor kind of a wait check's condition; undefined when it is no monitor. */
export function monitorKindOf(c: WaitCondition): MonitorSource | undefined {
  switch (c.kind) {
    case 'pr_changed': return 'pull_request';
    case 'issue_changed': return 'issue';
    case 'branch_changed': return 'branch';
    case 'deployment_changed': return 'deployment';
    case 'signal_received': return 'signal';
    default: return undefined;
  }
}

/** Where a monitor's settings are read: its repository (the job's, for a Signal) and the job's source. */
export const monitorsAt = (c: WaitCondition, job: Pick<Job, 'source'>): MonitorsAt => ({ repo: 'repo' in c ? c.repo : job.source?.repo, source: job.source?.source });

/**
 * A monitor's check with the deadline the settings give, at each pass, so a change applies with no restart: `deadlineMs`
 * after the wait began, and an hour past a time the job named at least.
 */
export function boundedCheck(check: WaitCheck, sinceMs: number, deadlineMs: number): WaitCheck {
  const wake = check.wakeAt ? Date.parse(check.wakeAt) : 0;
  const deadline = new Date(Math.max(sinceMs + deadlineMs, wake + OVERDUE_EVERY_MS)).toISOString();
  return deadline === check.deadline ? check : { ...check, deadline };
}

/** True when a monitor's bound ends its wait now: the action is `end` and its deadline passed. */
export const boundEnds = (check: WaitCheck, e: EffectiveMonitors, nowMs: number): boolean => e.atBound.action === 'end' && nowMs >= Date.parse(check.deadline);

/** The check after a monitor's check not met: as `afterCheck`, with the settings' longest time between checks, and no overdue to `park`. */
export function afterMonitorCheck(check: WaitCheck, result: string, nowMs: number, broken: boolean, e: EffectiveMonitors): { check: WaitCheck; overdue: boolean } {
  return afterCheck(check, result, nowMs, false, broken, { ...(e.maxEveryMs.ms ? { capMs: e.maxEveryMs.ms } : {}), park: e.atBound.action === 'park' });
}
