// Usage alerts (issue #3023, part 22): the spike rule per job, the tokens per minute of one job. A rule with `per` `job`
// looks at one job's use per minute in the window that ends at its last model call, and compares it with the usual rate:
// the median use of a job's minute, over the minutes with use of the jobs of the job's repository in the days before the
// window. It raises an alert when the rate is the rule's multiple of the baseline or more, and at least its minimum a
// minute, so small numbers do not alert. One alert per job; it clears when the rate goes back. Pure.
import { describe, expect, it } from 'vitest';
import { jobRateOf, jobSpikeCrossings, type SpikeAlertRule } from '../../src/domain/usage-alert-spike.ts';
import { DEFAULT_USAGE_ALERTS, planAlerts, usageAlertRulesProblem, type UsageAlert } from '../../src/domain/usage-alerts.ts';

const rule: SpikeAlertRule = {
  id: 'spike-job-tokens', kind: 'spike', per: 'job', on: true, severity: 'info', scope: { kind: 'all' }, metric: 'tokens', windowMinutes: 5, baselineDays: 14,
  multiple: 5, minimum: 1_000, cooldownMinutes: 60, dailyCap: 20,
};
const job = { id: 'j1', repo: 'o/r' };
const gate = { now: '2026-12-02T10:00:00.000Z', lastClearedAt: () => undefined, raisedToday: 0 };
const call = (input: number, costUsd?: number) => ({ input, output: 0, cacheRead: 0, cacheWrite: 0, ...(costUsd !== undefined ? { costUsd } : {}) });

describe('the default spike rule per job (issue #3023, part 22)', () => {
  it('is a default: a job\'s tokens per minute in 5 minutes against 5 times the usual minute over 14 days', () => {
    expect(DEFAULT_USAGE_ALERTS.rules.find((r) => r.id === 'spike-job-tokens')).toEqual({
      id: 'spike-job-tokens', kind: 'spike', per: 'job', on: true, severity: 'info', scope: { kind: 'all' }, metric: 'tokens', windowMinutes: 5, baselineDays: 14,
      multiple: 5, minimum: 1_000_000, cooldownMinutes: 60, dailyCap: 20,
    });
    expect(usageAlertRulesProblem(DEFAULT_USAGE_ALERTS)).toBeUndefined();
  });

  it('takes a window of 1 to 60 minutes per job, and of 5 to 1440 minutes for a scope', () => {
    expect(usageAlertRulesProblem({ rules: [{ ...rule, windowMinutes: 1 }] })).toBeUndefined();
    expect(usageAlertRulesProblem({ rules: [{ ...rule, windowMinutes: 61 }] })).toMatch(/1 to 60/);
    expect(usageAlertRulesProblem({ rules: [{ ...rule, windowMinutes: 0 }] })).toMatch(/1 to 60/);
    const { per: _per, ...scope } = rule;
    expect(usageAlertRulesProblem({ rules: [{ ...scope, windowMinutes: 1 }] })).toMatch(/5 to 1440/);
  });
});

describe('the job\'s rate', () => {
  it('is its tokens and cost of the window\'s calls a minute', () => {
    expect(jobRateOf([call(3_000, 0.3), call(2_000), { input: 1_000, output: 1_000, cacheRead: 2_000, cacheWrite: 1_000, costUsd: 0.2 }], 5)).toEqual({ tokens: 2_000, costUsd: 0.1 });
    expect(jobRateOf([], 5)).toEqual({ tokens: 0, costUsd: 0 });
  });
});

describe('the crossings of the spike rule per job', () => {
  it('raise one alert for the job at the multiple of the usual minute or more', () => {
    const e = jobSpikeCrossings(rule, { job, rate: { tokens: 6_000, costUsd: 0 }, baseline: { minutes: 40, tokens: 1_000, costUsd: 0 } });
    expect(e.bases).toEqual(['spike-job-tokens|tokens|job:j1']);
    expect(e.crossings).toEqual([{
      rule: 'spike-job-tokens', kind: 'spike', severity: 'info', metric: 'tokens', windowMinutes: 5, baselineDays: 14, baseline: 1_000,
      subject: 'job:j1', jobId: 'j1', repo: 'o/r', period: '', threshold: 5, used: 6_000, cap: 5_000, unit: 'tokens',
      base: 'spike-job-tokens|tokens|job:j1', key: 'spike-job-tokens|tokens|job:j1||5',
      text: 'The job used 6,000 tokens a minute in its last 5 minutes: 6.0 times the median minute of the jobs of o/r in the 14 days before (1,000 tokens).',
    }]);
  });

  it('raise nothing under the multiple, or under the minimum a minute', () => {
    expect(jobSpikeCrossings(rule, { job, rate: { tokens: 4_999, costUsd: 0 }, baseline: { minutes: 40, tokens: 1_000, costUsd: 0 } }).crossings).toEqual([]);
    expect(jobSpikeCrossings(rule, { job, rate: { tokens: 900, costUsd: 0 }, baseline: { minutes: 40, tokens: 100, costUsd: 0 } }).crossings).toEqual([]);
    expect(jobSpikeCrossings(rule, { job, rate: { tokens: 1_000, costUsd: 0 }, baseline: { minutes: 40, tokens: 100, costUsd: 0 } }).crossings).toHaveLength(1);
  });

  it('with no baseline minute, alert at the minimum, and say that the jobs used none', () => {
    const [c] = jobSpikeCrossings(rule, { job: { id: 'j2' }, rate: { tokens: 1_500, costUsd: 0 }, baseline: { minutes: 0, tokens: 0, costUsd: 0 } }).crossings;
    expect(c).toMatchObject({ subject: 'job:j2', used: 1_500, cap: 1_000, baseline: 0 });
    expect(c!.text).toBe('The job used 1,500 tokens a minute in its last 5 minutes; the jobs in the 14 days before used none.');
    expect(c).not.toHaveProperty('repo');
  });

  it('look at the cost a minute for a cost rule', () => {
    const cost: SpikeAlertRule = { ...rule, id: 'spike-job-cost', metric: 'costUsd', minimum: 0.5 };
    const [c] = jobSpikeCrossings(cost, { job, rate: { tokens: 0, costUsd: 1.3 }, baseline: { minutes: 10, tokens: 0, costUsd: 0.2 } }).crossings;
    expect(c).toMatchObject({ used: 1.3, cap: 1, baseline: 0.2, unit: 'USD' });
    expect(c!.text).toBe('The job spent $1.30 a minute in its last 5 minutes: 6.5 times the median minute of the jobs of o/r in the 14 days before ($0.20).');
  });

  it('look only at a job of the rule\'s repository, and at nothing with no rate', () => {
    expect(jobSpikeCrossings({ ...rule, scope: { kind: 'repo', repo: 'o/other' } }, { job, rate: { tokens: 1e9, costUsd: 0 }, baseline: { minutes: 0, tokens: 0, costUsd: 0 } })).toEqual({ bases: [], crossings: [] });
    expect(jobSpikeCrossings(rule, { job })).toEqual({ bases: ['spike-job-tokens|tokens|job:j1'], crossings: [] });
  });

  it('alert once while the rate lasts, and clear when it goes back', () => {
    const high = jobSpikeCrossings(rule, { job, rate: { tokens: 9_000, costUsd: 0 }, baseline: { minutes: 40, tokens: 1_000, costUsd: 0 } });
    const [facts] = planAlerts(rule, high, [], gate).raise;
    const open: UsageAlert = { ...facts!, id: 'a1', raisedAt: gate.now };
    expect(planAlerts(rule, jobSpikeCrossings(rule, { job, rate: { tokens: 12_000, costUsd: 0 }, baseline: { minutes: 40, tokens: 1_000, costUsd: 0 } }), [open], gate)).toEqual({ raise: [], clear: [] });
    const low = jobSpikeCrossings(rule, { job, rate: { tokens: 1_000, costUsd: 0 }, baseline: { minutes: 40, tokens: 1_000, costUsd: 0 } });
    expect(planAlerts(rule, low, [open], gate).clear).toEqual([{ alert: open, why: 'under' }]);
  });
});
