// Usage alerts (issue #3023, part 14): the reconciliation rule. For each usage-based account and UTC day of its `days`, it
// compares the token ledger's cost with what the Analytics API's daily report says, and raises an alert when the ledger is
// over the report by more than `share` percent (or differs either way, with `direction` `either`) and by `minimum` dollars at
// least. The alert names the account by a short hash only, never by its email.
import { describe, expect, it } from 'vitest';
import { DEFAULT_USAGE_ALERTS, usageAlertRulesProblem, type UsageAlertRule } from '../../src/domain/usage-alerts.ts';
import { accountLabel, reconcileCrossings, type ReconcileAlertRule } from '../../src/domain/usage-alert-reconcile.ts';
import type { ReconciliationRow, UsageReconciliation } from '../../src/domain/usage-reconciliation.ts';

const RULE: ReconcileAlertRule = { id: 'reconcile', kind: 'reconcile', on: true, severity: 'info', scope: { kind: 'all' }, share: 10, minimum: 1, days: 7, direction: 'above', cooldownMinutes: 60, dailyCap: 20 };
const row = (date: string, ledgerUsd: number, reportUsd: number | undefined, extra: Partial<ReconciliationRow> = {}): ReconciliationRow => ({
  account: 'ent@example.com', date, ledgerUsd, ledgerTokens: 1000, reportUsd, reportTokens: reportUsd === undefined ? undefined : 1000,
  differenceUsd: reportUsd === undefined ? undefined : Math.round((ledgerUsd - reportUsd) * 100) / 100, costKnown: true, unpricedTokens: 0, ...extra,
});
const recon = (rows: ReconciliationRow[]): UsageReconciliation => ({ from: '2026-11-25', to: '2026-12-01', accounts: ['ent@example.com'], rows, total: { ledgerUsd: 0, reportUsd: 0, differenceUsd: 0 } });
const label = accountLabel('ent@example.com');

describe('the reconciliation rule (issue #3023, part 14)', () => {
  it('is a default rule, on, info, ledger over the report by 10% and $1 at least, over 7 days', () => {
    expect(DEFAULT_USAGE_ALERTS.rules.map((r) => r.id)).toEqual(['budget', 'runaway-calls', 'runaway-cost', 'runaway-repeats', 'runaway-no-push', 'spike-tokens', 'spike-cost', 'drift-policy', 'drift-unpriced', 'drift-served', 'prompt-bloat', 'prompt-growth', 'prompt-reasoning', 'prompt-size', 'prompt-new', 'prompt-tier', 'reconcile-cost', 'spike-job-tokens', 'prompt-repeat', 'runaway-cache-writes', 'content-secret', 'content-override', 'content-url']);
    expect(DEFAULT_USAGE_ALERTS.rules.find((r) => r.id === 'reconcile-cost')).toEqual({ ...RULE, id: 'reconcile-cost' });
  });

  it('names an account by a short hash of it, never by its email', () => {
    expect(label).toMatch(/^[0-9a-f]{12}$/);
    expect(accountLabel('max@example.com')).not.toBe(label);
  });

  it('raises one alert per account and day the ledger is over the report by more than the share and the minimum', () => {
    const e = reconcileCrossings(RULE, recon([row('2026-11-30', 12, 10), row('2026-12-01', 10.5, 10), row('2026-11-29', 1.5, 1), row('2026-11-28', 8, 10)]));
    expect(e.bases).toEqual([`reconcile|account:${label}`]);
    expect(e.crossings).toEqual([{
      rule: 'reconcile', kind: 'reconcile', severity: 'info', subject: `account:${label}`, period: '2026-11-30', threshold: 10, used: 12, cap: 10, unit: 'USD',
      base: `reconcile|account:${label}`, key: `reconcile|account:${label}|2026-11-30`,
      text: `The token ledger says usage-based account ${label} cost $12.00 on 2026-11-30 (UTC), 20% over the $10.00 the Analytics API reported.`,
    }]);
    expect(JSON.stringify(e)).not.toContain('example.com');
  });

  it('with the direction either, also raises when the ledger is under the report', () => {
    const e = reconcileCrossings({ ...RULE, direction: 'either' }, recon([row('2026-11-28', 8, 10)]));
    expect(e.crossings.map((c) => [c.period, c.text])).toEqual([['2026-11-28', `The token ledger says usage-based account ${label} cost $8.00 on 2026-11-28 (UTC), 20% under the $10.00 the Analytics API reported.`]]);
  });

  it('skips a day with no report, a day whose cost is not known, and a day outside the rule\'s days', () => {
    const e = reconcileCrossings({ ...RULE, days: 2 }, recon([row('2026-12-01', 20, undefined), row('2026-11-30', 20, 10, { costKnown: false, unpricedTokens: 5 }), row('2026-11-29', 20, 10)]));
    expect(e.crossings).toEqual([]);
    expect(e.bases).toEqual([`reconcile|account:${label}`]);
  });

  it('raises for a ledger cost on a day the report says cost nothing', () => {
    const e = reconcileCrossings(RULE, recon([row('2026-12-01', 3, 0)]));
    expect(e.crossings.map((c) => c.text)).toEqual([`The token ledger says usage-based account ${label} cost $3.00 on 2026-12-01 (UTC), and the Analytics API reported $0.00.`]);
  });

  it('checks a rule: every job, a share from 1 to 1000 percent, a minimum of 0 or more, 1 to 30 days', () => {
    const problem = (r: Partial<ReconcileAlertRule>): string | undefined => usageAlertRulesProblem({ rules: [{ ...RULE, ...r } as UsageAlertRule] });
    expect(problem({})).toBeUndefined();
    expect(problem({ scope: { kind: 'repo', repo: 'owner/a' } })).toBe('rule reconcile: the scope is every job, as an account\'s report counts all of its use');
    expect(problem({ share: 0 })).toBe('rule reconcile: the share is a percent from 1 to 1000');
    expect(problem({ minimum: -1 })).toBe('rule reconcile: the minimum is 0 dollars or more');
    expect(problem({ days: 31 })).toBe('rule reconcile: the days are a whole number from 1 to 30');
  });
});
