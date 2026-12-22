// The health list (issue #3341, design.md "The health list"): every current red item across the hopper in one list, each
// with the part that failed, its severity, what failed, when it was first and last seen, how many times, what it relates to,
// a likely cause in plain words and a suggested fix. The list is read from each part's own records and state at each ask, so
// an item clears itself when the problem is gone: the next call of that part answered, the next sync worked. The knobs are
// the user's, in the database, an admin's to change in Settings. Pure.

/**
 * Where a red item is read from: `agent-call` the failed agent-call records, grouped by the caller's subsystem; `room-watcher`
 * the waiting room watcher's runs; `source-sync` a job source's sync; `outbox` the GitHub writes of intake that failed;
 * `plugin` a plugin that did not load; `lane` an unhealthy lane; `landing-batch` a landing batch, its revert or its back-merge;
 * `update` the self-update; `component-watcher` a component watcher's check or the drift it found; `job-failure` an open
 * problem or hand-off on the Failures page; `mcp-server` an MCP server attached to jobs whose last check failed (issue #3456).
 */
export const RED_SOURCES = ['agent-call', 'room-watcher', 'source-sync', 'outbox', 'plugin', 'lane', 'landing-batch', 'update', 'component-watcher', 'job-failure', 'mcp-server'] as const;
export type RedSource = (typeof RED_SOURCES)[number];
export const isRedSource = (v: unknown): v is RedSource => typeof v === 'string' && (RED_SOURCES as readonly string[]).includes(v);

export type RedSeverity = 'critical' | 'warning';

/** What a red item relates to, where it knows: the project, repository, job, issue or agent call, and a link to its page. */
export interface RedRelated { project?: string; repo?: string; jobId?: string; issue?: string; agentCallId?: string; url?: string }

/**
 * The suggested fix: `text`, what to do in plain words; `command`, a command that does it or shows more, where there is one;
 * `setting`, the UI place to change (a hash such as `#settings/questions`), where there is one.
 */
export interface RedFix { text: string; command?: string; setting?: string }

/**
 * A red item. `id`: the same for the same source, subsystem and cause, so repeated failures are one item with a `count`.
 * `subsystem`: the part that failed (`questions`, `plugin:<id>`, a source's name, a lane, a repository). `clearedAt`: the
 * problem is gone since then; the item stays listed for the knob's minutes, then leaves the list.
 */
export interface RedItem {
  id: string; source: RedSource; subsystem: string; severity: RedSeverity; what: string;
  firstSeen: string; lastSeen: string; count: number; related: RedRelated; cause: string; fix: RedFix; clearedAt?: string;
}

/** The health list: the items, red first and the most severe and newest first, and how many are red now. */
export interface RedList { at: string; red: number; items: RedItem[] }

/**
 * The knobs: `off`, the sources that do not count; `criticalAt`, from how many failures an item is critical, not a warning;
 * `clearedMinutes`, how long a cleared item stays listed (0: it leaves at once); `windowHours`, how far back the records and
 * events are read.
 */
export interface RedSettings { off: RedSource[]; criticalAt: number; clearedMinutes: number; windowHours: number }
export const DEFAULT_RED_SETTINGS: RedSettings = { off: [], criticalAt: 3, clearedMinutes: 60, windowHours: 24 };
export const MAX_RED_CRITICAL_AT = 1000;
export const MAX_RED_CLEARED_MINUTES = 7 * 24 * 60;
export const MAX_RED_WINDOW_HOURS = 30 * 24;

const within = (v: unknown, min: number, max: number): v is number => typeof v === 'number' && Number.isInteger(v) && v >= min && v <= max;

/** The settings as kept, over the defaults; a value out of bounds is the default, an unknown source is dropped. */
export function redSettingsOf(s: Partial<RedSettings> | undefined): RedSettings {
  const d = DEFAULT_RED_SETTINGS;
  return {
    off: Array.isArray(s?.off) ? RED_SOURCES.filter((x) => s.off!.includes(x)) : d.off,
    criticalAt: within(s?.criticalAt, 1, MAX_RED_CRITICAL_AT) ? s.criticalAt : d.criticalAt,
    clearedMinutes: within(s?.clearedMinutes, 0, MAX_RED_CLEARED_MINUTES) ? s.clearedMinutes : d.clearedMinutes,
    windowHours: within(s?.windowHours, 1, MAX_RED_WINDOW_HOURS) ? s.windowHours : d.windowHours,
  };
}

/** The severity of an item seen `count` times: critical from the knob's count, or when its part is down whatever the count. */
export const severityOf = (count: number, s: Pick<RedSettings, 'criticalAt'>, down = false): RedSeverity => (down || count >= s.criticalAt ? 'critical' : 'warning');

const SEVERITY_RANK: Record<RedSeverity, number> = { critical: 0, warning: 1 };

/**
 * The list from the items each source read: the sources the knob turns off left out, the cleared items past the knob's
 * minutes left out, red before cleared, then critical before warning, then the newest first.
 */
export function redListOf(items: readonly RedItem[], s: RedSettings, now: Date): RedList {
  const keepFrom = now.getTime() - s.clearedMinutes * 60_000;
  const kept = items.filter((i) => !s.off.includes(i.source) && (i.clearedAt === undefined || (s.clearedMinutes > 0 && Date.parse(i.clearedAt) >= keepFrom)));
  kept.sort((a, b) => Number(a.clearedAt !== undefined) - Number(b.clearedAt !== undefined) || SEVERITY_RANK[a.severity] - SEVERITY_RANK[b.severity] || b.lastSeen.localeCompare(a.lastSeen) || a.id.localeCompare(b.id));
  return { at: now.toISOString(), red: kept.filter((i) => i.clearedAt === undefined).length, items: kept };
}

/** The time `windowHours` before `now`: the records and events read start there. */
export const redWindowStart = (s: Pick<RedSettings, 'windowHours'>, now: Date): string => new Date(now.getTime() - s.windowHours * 3_600_000).toISOString();

/**
 * What `/api/health` carries of the health list (issue #3405): `count`, the red items; `critical`, the critical ones among
 * them; `at`, when the list was read. A cleared item counts in neither.
 */
export interface RedSummary { count: number; critical: number; at: string }

export const redSummaryOf = (l: RedList): RedSummary => ({
  count: l.red, critical: l.items.filter((i) => i.clearedAt === undefined && i.severity === 'critical').length, at: l.at,
});

/**
 * What changed between two health lists (issue #3405, `hopper red compare`, update.sh), by item id: `new`, the items red
 * now that were not red before; `newCritical`, the items critical and red now that were not critical and red before (a
 * warning that became critical counts); `gone`, the items red before that are not red now.
 */
export interface RedChanges { before: string; after: string; newCritical: RedItem[]; new: RedItem[]; gone: RedItem[] }

export function redChanges(before: RedList, after: RedList): RedChanges {
  const isRed = (i: RedItem) => i.clearedAt === undefined;
  const redBefore = new Map(before.items.filter(isRed).map((i) => [i.id, i]));
  const redAfter = after.items.filter(isRed), redAfterIds = new Set(redAfter.map((i) => i.id));
  return {
    before: before.at, after: after.at,
    newCritical: redAfter.filter((i) => i.severity === 'critical' && redBefore.get(i.id)?.severity !== 'critical'),
    new: redAfter.filter((i) => !redBefore.has(i.id)),
    gone: [...redBefore.values()].filter((i) => !redAfterIds.has(i.id)),
  };
}
