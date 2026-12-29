// The open usage alerts on the Usage view (issue #3501), grouped by their rule: one row per rule with how many alerts wait on
// a person, the newest one's time in the reader's own time zone, the jobs and repositories they name, and the alerts that
// Acknowledge and Snooze act on. An alert someone acknowledged or snoozed, or that cleared, is not in a group. Pure.
import type { UsageAlert, UsageAlertSeverity } from './wire.ts';
import { alertActions, waitingAlerts } from './usage-alerts.ts';

export interface AlertGroup {
  rule: string;
  severity: UsageAlertSeverity;
  count: number;
  /** The newest alert's words. */
  text: string;
  latestAt: string;
  jobIds: string[];
  repos: string[];
  /** The ids Acknowledge acts on, and those Snooze acts on. */
  acknowledge: string[];
  snooze: string[];
}

const RANK: Record<UsageAlertSeverity, number> = { critical: 0, warning: 1, info: 2 };
const uniq = (xs: (string | undefined)[]): string[] => [...new Set(xs.filter((x): x is string => !!x))].sort();

/** The groups, the most severe first, then the newest. */
export function alertGroups(view: { alerts: UsageAlert[] } | undefined, now: number): AlertGroup[] {
  const byRule = new Map<string, UsageAlert[]>();
  for (const a of waitingAlerts(view, now)) byRule.set(a.rule, [...(byRule.get(a.rule) ?? []), a]);
  const groups = [...byRule].map(([rule, alerts]): AlertGroup => {
    const newest = alerts.reduce((x, y) => (y.raisedAt > x.raisedAt ? y : x));
    const severity = alerts.reduce<UsageAlertSeverity>((s, a) => ((RANK[a.severity] ?? 3) < (RANK[s] ?? 3) ? a.severity : s), newest.severity);
    return {
      rule, severity, count: alerts.length, text: newest.text, latestAt: newest.raisedAt,
      jobIds: uniq(alerts.map((a) => a.jobId)), repos: uniq(alerts.map((a) => a.repo)),
      acknowledge: alerts.filter((a) => alertActions(a, now).acknowledge).map((a) => a.id),
      snooze: alerts.filter((a) => alertActions(a, now).snooze).map((a) => a.id),
    };
  });
  return groups.sort((a, b) => (RANK[a.severity] ?? 3) - (RANK[b.severity] ?? 3) || b.latestAt.localeCompare(a.latestAt));
}

const two = (n: number): string => String(n).padStart(2, '0');

/** An ISO time in the reader's own time zone: `2026-12-09 14:05`. */
export function localTime(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())} ${two(d.getHours())}:${two(d.getMinutes())}`;
}

/** A group's second line: how many, when the newest came, and where. */
export function groupLine(g: AlertGroup): string {
  const where = [...g.repos, ...(g.jobIds.length ? [`${g.jobIds.length} ${g.jobIds.length === 1 ? 'job' : 'jobs'}`] : [])];
  return [`${g.count} open`, `newest ${localTime(g.latestAt)}`, ...(where.length ? [where.join(', ')] : [])].join(' · ');
}
