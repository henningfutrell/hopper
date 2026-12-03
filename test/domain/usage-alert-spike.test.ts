// Usage alerts (issue #3023, part 3): the spike rule. A rule sums the tokens or the estimated cost of every job in its
// scope in a window that ends now, and compares the sum with the trailing baseline: the median of the same window on each
// of the days before. It raises an alert when the window holds the rule's multiple of the baseline or more, and at least
// its minimum, so small numbers do not alert. One cause alerts once; the alert clears when the numbers go back. Pure.
import { describe, expect, it } from 'vitest';
import { medianOf, spikeCrossings, spikeWindows, type SpikeAlertRule, type SpikeTotals } from '../../src/domain/usage-alert-spike.ts';
import { DEFAULT_USAGE_ALERTS, planAlerts, usageAlertRulesProblem, type UsageAlert } from '../../src/domain/usage-alerts.ts';

const rule: SpikeAlertRule = {
  id: 'spike-tokens', kind: 'spike', on: true, severity: 'warning', scope: { kind: 'all' }, metric: 'tokens', windowMinutes: 60, baselineDays: 3, multiple: 3, minimum: 1000,
  cooldownMinutes: 60, dailyCap: 20,
};
const totals = (...tokens: number[]): SpikeTotals[] => tokens.map((t) => ({ tokens: t, costUsd: t / 1000 }));
const gate = { now: '2026-12-02T10:00:00.000Z', lastClearedAt: () => undefined, raisedToday: 0 };

describe('the default spike rules (issue #3023, part 3)', () => {
  it('add a tokens and a cost spike rule: 1 hour against the median of the same hour over 14 days', () => {
    expect(DEFAULT_USAGE_ALERTS.rules.map((r) => r.id)).toEqual(['budget', 'runaway-calls', 'runaway-cost', 'runaway-repeats', 'runaway-no-push', 'spike-tokens', 'spike-cost', 'drift-policy', 'drift-unpriced', 'drift-served', 'prompt-bloat', 'prompt-growth', 'prompt-reasoning', 'prompt-size', 'prompt-new', 'prompt-tier', 'reconcile-cost', 'spike-job-tokens', 'prompt-repeat', 'runaway-cache-writes', 'content-secret', 'content-override', 'content-url']);
    expect(DEFAULT_USAGE_ALERTS.rules.slice(5, 7)).toEqual([
      { id: 'spike-tokens', kind: 'spike', on: true, severity: 'warning', scope: { kind: 'all' }, metric: 'tokens', windowMinutes: 60, baselineDays: 14, multiple: 3, minimum: 2_000_000, cooldownMinutes: 60, dailyCap: 20 },
      { id: 'spike-cost', kind: 'spike', on: true, severity: 'warning', scope: { kind: 'all' }, metric: 'costUsd', windowMinutes: 60, baselineDays: 14, multiple: 3, minimum: 10, cooldownMinutes: 60, dailyCap: 20 },
    ]);
    expect(usageAlertRulesProblem(DEFAULT_USAGE_ALERTS)).toBeUndefined();
  });

  it('refuses a spike rule with a multiple of 1 or less, a window or baseline out of range, or a minimum under 0', () => {
    expect(usageAlertRulesProblem({ rules: [rule] })).toBeUndefined();
    expect(usageAlertRulesProblem({ rules: [{ ...rule, multiple: 1 }] })).toMatch(/multiple/);
    expect(usageAlertRulesProblem({ rules: [{ ...rule, windowMinutes: 2 }] })).toMatch(/window/);
    expect(usageAlertRulesProblem({ rules: [{ ...rule, windowMinutes: 1441 }] })).toMatch(/window/);
    expect(usageAlertRulesProblem({ rules: [{ ...rule, baselineDays: 0 }] })).toMatch(/baseline/);
    expect(usageAlertRulesProblem({ rules: [{ ...rule, baselineDays: 31 }] })).toMatch(/baseline/);
    expect(usageAlertRulesProblem({ rules: [{ ...rule, minimum: -1 }] })).toMatch(/minimum/);
  });
});

describe('the spike windows and the baseline', () => {
  it('are the window that ends now, then the same window on each day before', () => {
    expect(spikeWindows('2026-12-02T10:00:00.000Z', rule)).toEqual([
      { from: '2026-12-02T09:00:00.000Z', to: '2026-12-02T10:00:00.000Z' },
      { from: '2026-12-01T09:00:00.000Z', to: '2026-12-01T10:00:00.000Z' },
      { from: '2026-11-30T09:00:00.000Z', to: '2026-11-30T10:00:00.000Z' },
      { from: '2026-11-29T09:00:00.000Z', to: '2026-11-29T10:00:00.000Z' },
    ]);
  });

  it('takes the median: the middle number, or the mean of the two middle ones', () => {
    expect(medianOf([])).toBe(0);
    expect(medianOf([5, 1, 3])).toBe(3);
    expect(medianOf([4, 1, 3, 10])).toBe(3.5);
  });
});

describe('a spike rule\'s crossings', () => {
  it('cross at the multiple of the median or over it, with the minimum at least', () => {
    const e = spikeCrossings(rule, { totals: totals(3000, 1000, 900, 5000) });
    expect(e.bases).toEqual(['spike-tokens|tokens|all']);
    expect(e.crossings).toEqual([{
      rule: 'spike-tokens', kind: 'spike', severity: 'warning', metric: 'tokens', windowMinutes: 60, baselineDays: 3, baseline: 1000,
      subject: 'all', period: '', threshold: 3, used: 3000, cap: 3000, unit: 'tokens', base: 'spike-tokens|tokens|all', key: 'spike-tokens|tokens|all||3',
      text: 'The jobs used 3,000 tokens in the last 60 minutes: 3.0 times the median of the same 60 minutes on the 3 days before (1,000 tokens).',
    }]);
  });

  it('do not cross under the multiple, or under the minimum however small the baseline', () => {
    expect(spikeCrossings(rule, { totals: totals(2999, 1000, 1000, 1000) }).crossings).toEqual([]);
    expect(spikeCrossings(rule, { totals: totals(999, 0, 0, 0) }).crossings).toEqual([]);
    expect(spikeCrossings(rule, { totals: totals(1000, 0, 0, 0) }).crossings).toHaveLength(1);
  });

  it('say the repository of a repository rule, and the cost in dollars', () => {
    const cost: SpikeAlertRule = { ...rule, id: 'spike-cost', metric: 'costUsd', minimum: 1, scope: { kind: 'repo', repo: 'owner/a' } };
    const [c] = spikeCrossings(cost, { totals: totals(4000, 1000, 1000, 1000) }).crossings;
    expect(c).toMatchObject({ subject: 'repo:owner/a', repo: 'owner/a', used: 4, baseline: 1, cap: 3, unit: 'USD', base: 'spike-cost|costUsd|repo:owner/a' });
    expect(c!.text).toBe('The jobs of owner/a spent $4.00 in the last 60 minutes: 4.0 times the median of the same 60 minutes on the 3 days before ($1.00).');
  });

  it('alert once while the spike lasts, and clear when the numbers go back', () => {
    const up = spikeCrossings(rule, { totals: totals(5000, 1000, 1000, 1000) });
    const first = planAlerts(rule, up, [], gate);
    expect(first.raise).toHaveLength(1);
    const open: UsageAlert = { ...first.raise[0]!, id: 'a1', raisedAt: gate.now };
    const higher = spikeCrossings(rule, { totals: totals(9000, 1000, 1000, 1000) });
    expect(planAlerts(rule, higher, [open], gate)).toEqual({ raise: [], clear: [] });
    const back = spikeCrossings(rule, { totals: totals(1200, 1000, 1000, 1000) });
    expect(planAlerts(rule, back, [open], gate)).toEqual({ raise: [], clear: [{ alert: open, why: 'under' }] });
  });
});
