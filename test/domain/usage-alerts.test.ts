// Usage alerts (issue #3023, part 1): the budget alert rule. A rule notifies at shares of a budget (default 50, 80 and 100
// percent) before the budget pause or hold fires: for one job's budget, the day's, and a repository's day. One cause alerts
// once: a higher share takes the place of a lower one, a share under every threshold clears it, a key cleared a short time
// ago is not raised again, and a rule raises at most its daily cap. Pure.
import { describe, expect, it } from 'vitest';
import { DEFAULT_TOKEN_BUDGET, type DaySpend, type MonthSpend, type TokenBudgetSettings } from '../../src/domain/token-budget.ts';
import {
  budgetCrossings, DEFAULT_USAGE_ALERTS, planAlerts, usageAlertRulesProblem, usageAlertsOf, type UsageAlert, type UsageAlertRule,
} from '../../src/domain/usage-alerts.ts';

const rule = DEFAULT_USAGE_ALERTS.rules[0] as Extract<UsageAlertRule, { kind: 'budget' }>;
const caps = (o: Partial<TokenBudgetSettings>): TokenBudgetSettings => ({ ...DEFAULT_TOKEN_BUDGET, ...o });
const day = (o: Partial<DaySpend> = {}): DaySpend => ({ day: '2026-12-02', total: { tokens: 0 }, repos: {}, ...o });
const month = (o: Partial<MonthSpend> = {}): MonthSpend => ({ month: '2026-12', total: { tokens: 0 }, repos: {}, ...o });
const job = (tokens: number, c: Partial<TokenBudgetSettings>, repo = 'owner/a') => ({ id: 'j1', repo, spend: { tokens }, caps: caps(c) });

const alertOf = (c: ReturnType<typeof budgetCrossings>['crossings'][number], o: Partial<UsageAlert> = {}): UsageAlert => ({
  id: `a-${c.threshold}`, ...c, raisedAt: '2026-12-02T10:00:00.000Z', ...o,
});

describe('the usage alert rules (issue #3023)', () => {
  it('has a budget rule by default: on, at 50, 80 and 100 percent', () => {
    expect(DEFAULT_USAGE_ALERTS.rules.slice(0, 1)).toEqual([{ id: 'budget', kind: 'budget', on: true, severity: 'warning', scope: { kind: 'all' }, thresholds: [50, 80, 100], cooldownMinutes: 60, dailyCap: 20 }]);
    expect(usageAlertsOf(undefined)).toEqual(DEFAULT_USAGE_ALERTS);
    expect(usageAlertsOf({ rules: [] })).toEqual({ rules: [] });
  });

  it('passes over a stored rule the hopper has no longer: a reconciliation rule, a cost metric, an unpriced or tier check', () => {
    const gone = [
      { id: 'reconcile-cost', kind: 'reconcile', on: true, severity: 'info', scope: { kind: 'all' }, share: 10, minimum: 1, days: 7, direction: 'above', cooldownMinutes: 60, dailyCap: 20 },
      { id: 'runaway-cost', kind: 'runaway', on: true, severity: 'warning', scope: { kind: 'all' }, metric: 'costUsd', limit: 25, windowMinutes: 10, action: 'notify', cooldownMinutes: 60, dailyCap: 20 },
      { id: 'spike-cost', kind: 'spike', on: true, severity: 'warning', scope: { kind: 'all' }, metric: 'costUsd', windowMinutes: 60, baselineDays: 14, multiple: 3, minimum: 10, cooldownMinutes: 60, dailyCap: 20 },
      { id: 'drift-unpriced', kind: 'drift', on: true, severity: 'info', scope: { kind: 'all' }, check: 'unpriced', windowMinutes: 60, cooldownMinutes: 60, dailyCap: 20 },
      { id: 'prompt-tier', kind: 'prompt', on: true, severity: 'info', scope: { kind: 'all' }, check: 'tier', windowMinutes: 60, limit: 1.5, minimum: 100_000, cooldownMinutes: 60, dailyCap: 20 },
    ] as unknown as UsageAlertRule[];
    expect(usageAlertsOf({ rules: [rule, ...gone] })).toEqual({ rules: [rule] });
  });

  it('refuses rules with the same id, no threshold, or a threshold out of range', () => {
    expect(usageAlertRulesProblem({ rules: [rule, rule] })).toMatch(/budget.*twice/);
    expect(usageAlertRulesProblem({ rules: [{ ...rule, thresholds: [] }] })).toMatch(/threshold/);
    expect(usageAlertRulesProblem({ rules: [{ ...rule, thresholds: [0] }] })).toMatch(/threshold/);
    expect(usageAlertRulesProblem({ rules: [{ ...rule, thresholds: [101] }] })).toMatch(/threshold/);
    expect(usageAlertRulesProblem({ rules: [rule, { ...rule, id: 'repo-a', scope: { kind: 'repo', repo: 'owner/a' }, thresholds: [25] }] })).toBeUndefined();
  });
});

describe('the budget crossings', () => {
  it('names nothing while no budget is on', () => {
    expect(budgetCrossings(rule, { job: job(1e9, {}), day: day({ total: { tokens: 1e9 } }), caps: caps({}) }).crossings).toEqual([]);
  });

  it('names the highest threshold the job\'s spend reached, with its numbers and plain words', () => {
    const r = budgetCrossings(rule, { job: job(812, { jobTokens: 1000 }), day: day(), caps: caps({}) });
    expect(r.crossings).toEqual([{
      rule: 'budget', kind: 'budget', severity: 'warning', budget: 'jobTokens', subject: 'job:j1', jobId: 'j1', repo: 'owner/a', period: '',
      threshold: 80, used: 812, cap: 1000, unit: 'tokens', base: 'budget|jobTokens|job:j1', key: 'budget|jobTokens|job:j1||80',
      text: 'The job reached 80% of its token budget: 812 of 1,000 tokens.',
    }]);
    expect(r.bases).toContain('budget|jobTokens|job:j1');
    expect(budgetCrossings(rule, { job: job(499, { jobTokens: 1000 }), day: day(), caps: caps({}) }).crossings).toEqual([]);
  });

  it('names the day\'s and the repository\'s day budget, by UTC day', () => {
    const d = day({ total: { tokens: 6_000 }, repos: { 'owner/a': { tokens: 1000 } } });
    const r = budgetCrossings(rule, { job: job(0, {}), day: d, caps: caps({ dayTokens: 10_000, repoDayTokens: 1000 }) });
    expect(r.crossings.map((c) => [c.key, c.text])).toEqual([
      ['budget|dayTokens|day|2026-12-02|50', 'The jobs reached 50% of the day\'s token budget on 2026-12-02 (UTC): 6,000 of 10,000 tokens.'],
      ['budget|repoDayTokens|repo:owner/a|2026-12-02|100', 'The jobs of owner/a reached 100% of its day\'s token budget on 2026-12-02 (UTC): 1,000 of 1,000 tokens.'],
    ]);
  });

  it('names the month\'s and the repository\'s month budget, by UTC month (part 10)', () => {
    const m = month({ total: { tokens: 85_000 }, repos: { 'owner/a': { tokens: 600 } } });
    const r = budgetCrossings(rule, { job: job(0, {}), day: day(), month: m, caps: caps({ monthTokens: 100_000, repoMonthTokens: 1000 }) });
    expect(r.crossings.map((c) => [c.subject, c.key, c.text])).toEqual([
      ['month', 'budget|monthTokens|month|2026-12|80', 'The jobs reached 80% of the month\'s token budget in 2026-12 (UTC): 85,000 of 100,000 tokens.'],
      ['repo:owner/a', 'budget|repoMonthTokens|repo:owner/a|2026-12|50', 'The jobs of owner/a reached 50% of its month\'s token budget in 2026-12 (UTC): 600 of 1,000 tokens.'],
    ]);
    expect(r.bases).toEqual(expect.arrayContaining(['budget|monthTokens|month', 'budget|repoMonthTokens|repo:owner/a']));
    // No month read: the month's bases are not looked at, so an open month alert stays as it is.
    expect(budgetCrossings(rule, { job: job(0, {}), day: day(), caps: caps({ monthTokens: 100 }) }).bases.some((b) => b.includes('onth'))).toBe(false);
    // A rule of one repository looks at its repository's month, not the month of every job.
    const mine = { ...rule, id: 'a', scope: { kind: 'repo' as const, repo: 'owner/a' } };
    expect(budgetCrossings(mine, { job: job(0, {}), day: day(), month: m, caps: caps({ monthTokens: 100_000, repoMonthTokens: 1000 }) }).crossings.map((c) => c.subject)).toEqual(['repo:owner/a']);
  });

  it('names the job\'s project\'s month budget, by UTC month (issue #3022 part 14)', () => {
    const m = month({ projects: { 'billing': { tokens: 9_000 } } });
    const input = { job: { ...job(0, {}), project: 'billing' }, day: day(), month: m, caps: caps({ projectMonthTokens: 10_000 }) };
    const r = budgetCrossings(rule, input);
    expect(r.crossings.map((c) => [c.subject, c.key, c.text])).toEqual([
      ['project:billing', 'budget|projectMonthTokens|project:billing|2026-12|80', 'The jobs of the project billing reached 80% of its month\'s token budget in 2026-12 (UTC): 9,000 of 10,000 tokens.'],
    ]);
    expect(r.bases).toEqual(expect.arrayContaining(['budget|projectMonthTokens|project:billing']));
    // A job of no project, or no month read, does not look at a project's month.
    expect(budgetCrossings(rule, { ...input, job: job(0, {}) }).bases.some((b) => b.includes('project'))).toBe(false);
    const { month: _read, ...noMonth } = input;
    expect(budgetCrossings(rule, noMonth).bases.some((b) => b.includes('project'))).toBe(false);
    // A project can span repositories: a rule of one repository does not look at it.
    const mine = { ...rule, id: 'a', scope: { kind: 'repo' as const, repo: 'owner/a' } };
    expect(budgetCrossings(mine, input).crossings).toEqual([]);
  });

  it('a rule of one repository looks only at that repository', () => {
    const mine = { ...rule, id: 'a', scope: { kind: 'repo' as const, repo: 'owner/a' } };
    const d = day({ total: { tokens: 1000 }, repos: { 'owner/b': { tokens: 1000 } } });
    expect(budgetCrossings(mine, { job: job(1000, { jobTokens: 1000 }, 'owner/b'), day: d, caps: caps({ dayTokens: 1000, repoDayTokens: 1000 }) }).crossings).toEqual([]);
    expect(budgetCrossings(mine, { job: job(1000, { jobTokens: 1000 }), day: d, caps: caps({ dayTokens: 1000 }) }).crossings.map((c) => c.subject)).toEqual(['job:j1']);
  });
});

describe('the alert plan', () => {
  const now = '2026-12-02T11:00:00.000Z';
  const gate = { now, lastClearedAt: () => undefined, raisedToday: 0 };
  const at = (tokens: number) => budgetCrossings(rule, { job: job(tokens, { jobTokens: 1000 }), day: day(), caps: caps({}) });

  it('raises a new crossing, and not one that is open', () => {
    const e = at(600);
    expect(planAlerts(rule, e, [], gate)).toEqual({ raise: e.crossings, clear: [] });
    expect(planAlerts(rule, e, [alertOf(e.crossings[0]!)], gate)).toEqual({ raise: [], clear: [] });
  });

  it('a higher share takes the place of a lower one; a share under every threshold clears it', () => {
    const fifty = alertOf(at(600).crossings[0]!);
    const e = at(900);
    expect(planAlerts(rule, e, [fifty], gate)).toEqual({ raise: e.crossings, clear: [{ alert: fifty, why: 'superseded' }] });
    expect(planAlerts(rule, at(10), [fifty], gate)).toEqual({ raise: [], clear: [{ alert: fifty, why: 'under' }] });
  });

  it('does not raise a key again within its cool-down, nor past the daily cap', () => {
    const e = at(600);
    expect(planAlerts(rule, e, [], { ...gate, lastClearedAt: () => '2026-12-02T10:30:00.000Z' }).raise).toEqual([]);
    expect(planAlerts(rule, e, [], { ...gate, lastClearedAt: () => '2026-12-02T09:59:00.000Z' }).raise).toEqual(e.crossings);
    expect(planAlerts(rule, e, [], { ...gate, raisedToday: 20 }).raise).toEqual([]);
  });

  it('a rule turned off raises nothing and clears what it raised', () => {
    const fifty = alertOf(at(600).crossings[0]!);
    expect(planAlerts({ ...rule, on: false }, at(900), [fifty], gate)).toEqual({ raise: [], clear: [{ alert: fifty, why: 'off' }] });
  });
});
