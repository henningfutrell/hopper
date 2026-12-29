// Usage alerts in the UI (issue #3023 part 4, design.md "Usage alerts"): Needs you's Alerts row — the open alerts no person
// acknowledged or snoozed, the critical ones first —, an alert's state in words and the acts it offers, the reads of the job
// view's Alerts panel, and the rules in Settings, one line each and as JSON. Numbers and the
// alert's own plain words only: an alert holds no prompt text. Part 5: the "would have fired" preview of the rules being
// edited (POST /ui/api/usage-alerts/preview), in words. Part 6: the drift rule's line. Part 7: the rogue prompt rule's line (part 16: its reasoning check; part 18: its new check; part 19: its tier check; part 23: its repeat check). Part 14: the reconciliation rule's line. Issue #3501: a rule's
// parts for the rules table, and the search over it. Pure.
import type { RulePreview, UsageAlert, UsageAlertPreview, UsageAlertRule, UsageAlertSeverity } from './wire.ts';

/** Needs you's read: open and not snoozed. */
export const OPEN_ALERTS_PATH = '/api/usage/alerts?state=open';
/** The job view's read: the job's alerts, cleared ones too. */
export const jobAlertsPath = (jobId: string): string => `/api/usage/alerts?${new URLSearchParams({ state: 'all', job: jobId, limit: '50' })}`;

/** Snooze choices, in minutes. */
export const SNOOZES: readonly { minutes: number; label: string }[] = [{ minutes: 60, label: '1 hour' }, { minutes: 1440, label: '1 day' }];

/** An ISO time as a person reads it, the same in every browser: `2026-12-09 00:00 UTC`. */
const utc = (iso: string): string => `${new Date(iso).toISOString().slice(0, 16).replace('T', ' ')} UTC`;

const RANK: Record<UsageAlertSeverity, number> = { critical: 0, warning: 1, info: 2 };
const WORD: Record<UsageAlertSeverity, string> = { critical: 'Critical', warning: 'Warning', info: 'Info' };
export const severityWord = (s: UsageAlertSeverity): string => WORD[s] ?? s;

const snoozed = (a: UsageAlert, now: number): boolean => a.snoozedUntil !== undefined && Date.parse(a.snoozedUntil) > now;
/** Open, not acknowledged and not snoozed now: an alert that waits on a person. */
export const waitsOnPerson = (a: UsageAlert, now: number): boolean => !a.clearedAt && !a.acknowledgedAt && !snoozed(a, now);

const listOf = (view: { alerts: UsageAlert[] } | undefined): UsageAlert[] => (Array.isArray(view?.alerts) ? view.alerts : []);

/** The alerts that wait on a person, the most severe first, then the newest. */
export function waitingAlerts(view: { alerts: UsageAlert[] } | undefined, now: number): UsageAlert[] {
  return listOf(view).filter((a) => waitsOnPerson(a, now)).sort((a, b) => (RANK[a.severity] ?? 3) - (RANK[b.severity] ?? 3) || b.raisedAt.localeCompare(a.raisedAt));
}

/** Needs you's Alerts row: one line per alert that waits on a person. */
export const openAlertLines = (view: { alerts: UsageAlert[] } | undefined, now: number): string[] =>
  waitingAlerts(view, now).map((a) => `${severityWord(a.severity)}: ${a.text} Rule ${a.rule}, raised ${utc(a.raisedAt)}.`);

/** Of those, the critical ones: they mark the nav badge. */
export const criticalAlerts = (view: { alerts: UsageAlert[] } | undefined, now: number): number => waitingAlerts(view, now).filter((a) => a.severity === 'critical').length;

const CLEARED: Record<NonNullable<UsageAlert['cleared']>, string> = {
  under: 'the numbers went back under the rule', superseded: 'a higher threshold took its place', off: 'its rule is off or gone',
};

/** An alert's state in words. */
export function alertState(a: UsageAlert, now: number): string {
  if (a.clearedAt) return `Cleared ${utc(a.clearedAt)}${a.cleared ? `: ${CLEARED[a.cleared] ?? a.cleared}` : ''}`;
  const parts = [`Open since ${utc(a.raisedAt)}`];
  if (a.acknowledgedAt) parts.push(`acknowledged${a.acknowledgedBy ? ` by ${a.acknowledgedBy}` : ''}`);
  if (snoozed(a, now)) parts.push(`snoozed until ${utc(a.snoozedUntil!)}`);
  return parts.join(' · ');
}

/** What a person can do to it: acknowledge it once, snooze it while it is not snoozed; nothing once it cleared. */
export const alertActions = (a: UsageAlert, now: number): { acknowledge: boolean; snooze: boolean } =>
  ({ acknowledge: !a.clearedAt && !a.acknowledgedAt, snooze: !a.clearedAt && !snoozed(a, now) });

/** A list's order: the open ones first, then the newest. */
export const alertLines = (alerts: readonly UsageAlert[]): UsageAlert[] =>
  [...alerts].sort((a, b) => Number(Boolean(a.clearedAt)) - Number(Boolean(b.clearedAt)) || b.raisedAt.localeCompare(a.raisedAt));

const METRIC: Record<string, (n: number) => string> = {
  tokens: (n) => `${n.toLocaleString('en-US')} tokens`,
  costUsd: (n) => `$${n.toFixed(2)}`,
  calls: (n) => `${n.toLocaleString('en-US')} model calls`,
  retries: (n) => `${n.toLocaleString('en-US')} retries`,
  repeats: (n) => `${n.toLocaleString('en-US')} times the same tool call`,
  noPush: (n) => `${n.toLocaleString('en-US')} model calls with no push`,
  cacheWrites: (n) => `${n.toLocaleString('en-US')} tokens written to the cache`,
};
const amount = (metric: string, n: number): string => (METRIC[metric] ?? ((x: number) => `${x} ${metric}`))(n);

const CONTENT: Record<string, string> = { secret: 'a prompt that holds a secret or a key', override: 'a prompt that tells the agent to ignore its rules', url: 'a prompt with a URL to a host other than' };

const DRIFT: Record<string, string> = { policy: 'a model the routing policy does not allow', unpriced: 'a model with no price', served: 'a served model other than the one asked for' };

/** A rule's parts, for the rules table in Settings (issue #3501): its scope, its condition, and its limits on sending. */
export function ruleParts(r: UsageAlertRule): { scope: string; condition: string; limits: string } {
  const scope = r.kind === 'reconcile' ? 'every usage-based account' : r.scope.kind === 'repo' ? `repository ${r.scope.repo}` : 'every job';
  const what = r.kind === 'budget' ? `at ${r.thresholds.join(', ')}% of each token budget`
    : r.kind === 'runaway' ? `${amount(r.metric, r.limit)} in ${r.windowMinutes} min of one job · ${r.action}`
      : r.kind === 'spike' && r.per === 'job' ? `${r.multiple}× the median minute of the repository's jobs over ${r.baselineDays} days, ${amount(r.metric, r.minimum)} a minute at least, in ${r.windowMinutes} min of one job`
      : r.kind === 'spike' ? `${r.multiple}× the median of the same ${r.windowMinutes} min over ${r.baselineDays} days, ${amount(r.metric, r.minimum)} at least`
        : r.kind === 'drift' ? `${DRIFT[r.check]}, in ${r.windowMinutes} min of one job`
          : r.kind === 'content' ? `${CONTENT[r.check]}${r.check === 'url' ? ` ${(r.allowedHosts ?? []).join(', ') || 'none'}` : ''}, checked in memory, never kept`
          : r.kind === 'reconcile' ? `the token ledger ${r.direction === 'above' ? 'over' : 'over or under'} the Analytics API's daily report by more than ${r.share}% and $${r.minimum.toFixed(2)}, on each of ${r.days} days`
          : r.check === 'bloat' ? `fresh input ${r.limit}× the output or more, ${amount('tokens', r.minimum)} at least, in ${r.windowMinutes} min of one job`
            : r.check === 'size' ? `a prompt ${r.limit}× the median of the repository's calls in the ${r.baselineDays ?? 0} days before or more, ${amount('tokens', r.minimum)} at least, in ${r.windowMinutes} min of one job`
            : r.check === 'repeat' ? `the same prompt ${r.limit} times or more, ${amount('tokens', r.minimum)} at least, in ${r.windowMinutes} min of one job`
            : r.check === 'tier' ? `a model ${r.limit}× the cheap model's input price or more on a job routed to it, ${amount('tokens', r.minimum)} at least, in ${r.windowMinutes} min of one job`
            : r.check === 'new' ? `a model or harness that none of the repository's ${r.limit} calls or more in the ${r.baselineDays ?? 0} days before used, ${amount('tokens', r.minimum)} at least, in ${r.windowMinutes} min of one job`
            : r.check === 'reasoning' ? `${r.minimum.toLocaleString('en-US')} reasoning tokens or more from a model whose ${r.limit} calls or more in the ${r.baselineDays ?? 0} days before used none, in ${r.windowMinutes} min of one job`
            : `a context that grew at ${r.limit} model calls in a row, to ${amount('tokens', r.minimum)} at least, in ${r.windowMinutes} min of one job`;
  const limits = [`cool-down ${r.cooldownMinutes} min`, `at most ${r.dailyCap} a day`,
    ...(r.quietHours ? [`quiet ${r.quietHours.from} to ${r.quietHours.to} ${r.quietHours.timeZone}`] : [])].join(' · ');
  return { scope, condition: what, limits };
}

/** A rule in one line. */
export function ruleLine(r: UsageAlertRule): string {
  const p = ruleParts(r);
  return [r.id, r.on ? 'on' : 'off', r.severity, p.scope, p.condition, p.limits].join(' · ');
}

/** The rules a search matches: by id, kind, severity, scope or condition, case ignored. Each with its place in the list. */
export function searchRules(rules: readonly UsageAlertRule[], q: string): { rule: UsageAlertRule; at: number }[] {
  const words = q.toLowerCase().split(/\s+/).filter(Boolean);
  return rules.map((rule, at) => ({ rule, at })).filter(({ rule }) => {
    const hay = `${ruleLine(rule)} ${rule.kind}`.toLowerCase();
    return words.every((w) => hay.includes(w));
  });
}

export const rulesText = (rules: readonly UsageAlertRule[]): string => JSON.stringify(rules, null, 2);

type Checked<T> = { ok: true; body: T } | { ok: false; error: string };

/** What a save of the rules sends: the whole list, or nothing when it did not change. The daemon checks each rule. */
export function rulesBody(text: string, was: readonly UsageAlertRule[]): Checked<{ rules: unknown[] } | undefined> {
  let v: unknown;
  try { v = JSON.parse(text); } catch { return { ok: false, error: 'Rules: not JSON' }; }
  if (!Array.isArray(v)) return { ok: false, error: 'Rules: a JSON list of rules' };
  return { ok: true, body: JSON.stringify(v) === JSON.stringify(was) ? undefined : { rules: v } };
}

/** What a preview of the rules being edited sends: the list as it is, saved or not. */
export function previewBody(text: string): Checked<{ rules: unknown[] }> {
  const checked = rulesBody(text, []);
  if (!checked.ok) return checked;
  return { ok: true, body: { rules: JSON.parse(text) as unknown[] } };
}

/** How many of a rule's newest previewed alerts the preview shows. */
export const PREVIEW_SHOWN = 3;

const days = (p: UsageAlertPreview): number => Math.round((Date.parse(p.to) - Date.parse(p.from)) / 86_400_000);

/** One rule's preview in words: what it would have raised, then its newest alerts. */
export function previewLines(p: UsageAlertPreview, r: RulePreview): { head: string; alerts: string[] } {
  if (!r.previewed) return { head: `${r.rule}: ${r.why ?? 'not previewed.'}`, alerts: [] };
  const n = r.raised, span = `in the last ${days(p)} days`;
  const head = n === 0 ? `${r.rule}: would have raised no alert ${span}.` : `${r.rule}: would have raised ${n} alert${n === 1 ? '' : 's'} ${span}.`;
  return { head, alerts: r.alerts.slice(0, PREVIEW_SHOWN).map((a) => `${utc(a.raisedAt)}: ${a.text}`) };
}
