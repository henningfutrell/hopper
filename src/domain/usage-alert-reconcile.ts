// The reconciliation rule (issue #3023, part 14, design.md "Usage alerts"): a usage alert rule that looks at the
// reconciliation of the token ledger with the Analytics API's daily report (issue #3021, design.md "Reconciliation") — for
// each usage-based account and each UTC day of the rule's last `days` that has a report and whose cost is known — and raises
// an alert when the ledger's cost is over the report's by more than `share` percent (with `direction` `either`, also under
// it) and by `minimum` dollars at least. The report counts all of the account's use, also work outside the hopper, so by
// default only a ledger over the report alerts. One alert per account and day; it clears when the day no longer differs so,
// or leaves the rule's days. The alert names the account by a short hash of it (`accountLabel`), never its email: an alert's
// event goes to webhooks and the outbound channels. Counts only. Pure.
import { createHash } from 'node:crypto';
import type { RuleEvaluation, UsageAlertFacts, UsageAlertRuleBase } from './usage-alerts.ts';
import type { UsageReconciliation } from './usage-reconciliation.ts';

export const RECONCILE_DIRECTIONS = ['above', 'either'] as const;
export type ReconcileDirection = (typeof RECONCILE_DIRECTIONS)[number];

/** A reconciliation rule: over how many days up to yesterday, by what share in percent and what least amount in dollars. */
export interface ReconcileAlertRule extends UsageAlertRuleBase { kind: 'reconcile'; share: number; minimum: number; days: number; direction: ReconcileDirection }

export const RECONCILE_DAYS_MAX = 30;

/** What a problem with a reconciliation rule is, or undefined. */
export function reconcileRuleProblem(r: ReconcileAlertRule): string | undefined {
  if (r.scope.kind !== 'all') return `rule ${r.id}: the scope is every job, as an account's report counts all of its use`;
  if (!(r.share >= 1 && r.share <= 1000)) return `rule ${r.id}: the share is a percent from 1 to 1000`;
  if (!(r.minimum >= 0)) return `rule ${r.id}: the minimum is 0 dollars or more`;
  if (!Number.isInteger(r.days) || r.days < 1 || r.days > RECONCILE_DAYS_MAX) return `rule ${r.id}: the days are a whole number from 1 to ${RECONCILE_DAYS_MAX}`;
  return undefined;
}

/** An account's name in an alert: the first 12 hex digits of the SHA-256 of it. */
export const accountLabel = (account: string): string => createHash('sha256').update(account).digest('hex').slice(0, 12);

const usd = (n: number): string => `$${n.toFixed(2)}`;
const DAY_MS = 86_400_000;

/** The base of each usage-based account of the reconciliation, and one crossing per account and day that differs. */
export function reconcileCrossings(rule: ReconcileAlertRule, r: UsageReconciliation): RuleEvaluation {
  const from = new Date(Date.parse(`${r.to}T00:00:00.000Z`) - (rule.days - 1) * DAY_MS).toISOString().slice(0, 10);
  const baseOf = (account: string): string => `${rule.id}|account:${accountLabel(account)}`;
  const crossings: UsageAlertFacts[] = [];
  for (const row of r.rows) {
    const report = row.reportUsd;
    if (report === undefined || !row.costKnown || row.date < from || row.date > r.to) continue;
    const difference = row.ledgerUsd - report;
    if (rule.direction === 'above' && difference <= 0) continue;
    if (Math.abs(difference) < rule.minimum || difference === 0) continue;
    const percent = report > 0 ? (Math.abs(difference) / report) * 100 : Infinity;
    if (percent <= rule.share) continue;
    const label = accountLabel(row.account), base = baseOf(row.account);
    const head = `The token ledger says usage-based account ${label} cost ${usd(row.ledgerUsd)} on ${row.date} (UTC)`;
    crossings.push({
      rule: rule.id, kind: 'reconcile', severity: rule.severity, subject: `account:${label}`, period: row.date,
      threshold: rule.share, used: row.ledgerUsd, cap: report, unit: 'USD', base, key: `${base}|${row.date}`,
      text: report > 0
        ? `${head}, ${Math.round(percent)}% ${difference > 0 ? 'over' : 'under'} the ${usd(report)} the Analytics API reported.`
        : `${head}, and the Analytics API reported ${usd(report)}.`,
    });
  }
  return { bases: r.accounts.map(baseOf), crossings };
}
