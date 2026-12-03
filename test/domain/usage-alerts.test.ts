// Usage alerts (issue #3023, part 1): the budget alert rule. A rule notifies at shares of a budget (default 50, 80 and 100
// percent) before the budget pause or hold fires: for one job's budget, the day's, and a repository's day. One cause alerts
// once: a higher share takes the place of a lower one, a share under every threshold clears it, a key cleared a short time
// ago is not raised again, and a rule raises at most its daily cap. Pure.
import { describe, expect, it } from 'vitest';
import { DEFAULT_TOKEN_BUDGET, type DaySpend, type MonthSpend, type TokenBudgetSettings } from '../../src/domain/token-budget.ts';
import {
  budgetCrossings, DEFAULT_USAGE_ALERTS, planAlerts, usageAlertRulesProblem, usageAlertsOf, type UsageAlert, type UsageAlertRule,
} from '../../src/domain/usage-alerts.ts';
import { accountLabel } from '../../src/domain/usage-alert-reconcile.ts';

const rule = DEFAULT_USAGE_ALERTS.rules[0] as Extract<UsageAlertRule, { kind: 'budget' }>;
const caps = (o: Partial<TokenBudgetSettings>): TokenBudgetSettings => ({ ...DEFAULT_TOKEN_BUDGET, ...o });
const day = (o: Partial<DaySpend> = {}): DaySpend => ({ day: '2026-12-02', total: { tokens: 0, costUsd: 0 }, repos: {}, ...o });
const month = (o: Partial<MonthSpend> = {}): MonthSpend => ({ month: '2026-12', total: { tokens: 0, costUsd: 0 }, repos: {}, ...o });
const job = (tokens: number, c: Partial<TokenBudgetSettings>, repo = 'owner/a') => ({ id: 'j1', repo, spend: { tokens, costUsd: 0 }, caps: caps(c) });

const alertOf = (c: ReturnType<typeof budgetCrossings>['crossings'][number], o: Partial<UsageAlert> = {}): UsageAlert => ({
  id: `a-${c.threshold}`, ...c, raisedAt: '2026-12-02T10:00:00.000Z', ...o,
});

describe('the usage alert rules (issue #3023)', () => {
  it('has a budget rule by default: on, at 50, 80 and 100 percent', () => {
    expect(DEFAULT_USAGE_ALERTS.rules.slice(0, 1)).toEqual([{ id: 'budget', kind: 'budget', on: true, severity: 'warning', scope: { kind: 'all' }, thresholds: [50, 80, 100], cooldownMinutes: 60, dailyCap: 20 }]);
    expect(usageAlertsOf(undefined)).toEqual(DEFAULT_USAGE_ALERTS);
    expect(usageAlertsOf({ rules: [] })).toEqual({ rules: [] });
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
    expect(budgetCrossings(rule, { job: job(1e9, {}), day: day({ total: { tokens: 1e9, costUsd: 1e6 } }), caps: caps({}) }).crossings).toEqual([]);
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
    const d = day({ total: { tokens: 0, costUsd: 6 }, repos: { 'owner/a': { tokens: 1000, costUsd: 6 } } });
    const r = budgetCrossings(rule, { job: job(0, {}), day: d, caps: caps({ dayCostUsd: 10, repoDayTokens: 1000 }) });
    expect(r.crossings.map((c) => [c.key, c.text])).toEqual([
      ['budget|dayCostUsd|day|2026-12-02|50', 'The jobs reached 50% of the day\'s cost budget on 2026-12-02 (UTC): $6.00 of $10.00.'],
      ['budget|repoDayTokens|repo:owner/a|2026-12-02|100', 'The jobs of owner/a reached 100% of its day\'s token budget on 2026-12-02 (UTC): 1,000 of 1,000 tokens.'],
    ]);
  });

  it('names the month\'s and the repository\'s month budget, by UTC month (part 10)', () => {
    const m = month({ total: { tokens: 0, costUsd: 85 }, repos: { 'owner/a': { tokens: 600, costUsd: 0 } } });
    const r = budgetCrossings(rule, { job: job(0, {}), day: day(), month: m, caps: caps({ monthCostUsd: 100, repoMonthTokens: 1000 }) });
    expect(r.crossings.map((c) => [c.subject, c.key, c.text])).toEqual([
      ['month', 'budget|monthCostUsd|month|2026-12|80', 'The jobs reached 80% of the month\'s cost budget in 2026-12 (UTC): $85.00 of $100.00.'],
      ['repo:owner/a', 'budget|repoMonthTokens|repo:owner/a|2026-12|50', 'The jobs of owner/a reached 50% of its month\'s token budget in 2026-12 (UTC): 600 of 1,000 tokens.'],
    ]);
    expect(r.bases).toEqual(expect.arrayContaining(['budget|monthTokens|month', 'budget|repoMonthCostUsd|repo:owner/a']));
    // No month read: the month's bases are not looked at, so an open month alert stays as it is.
    expect(budgetCrossings(rule, { job: job(0, {}), day: day(), caps: caps({ monthCostUsd: 100 }) }).bases.some((b) => b.includes('onth'))).toBe(false);
    // A rule of one repository looks at its repository's month, not the month of every job.
    const mine = { ...rule, id: 'a', scope: { kind: 'repo' as const, repo: 'owner/a' } };
    expect(budgetCrossings(mine, { job: job(0, {}), day: day(), month: m, caps: caps({ monthCostUsd: 100, repoMonthTokens: 1000 }) }).crossings.map((c) => c.subject)).toEqual(['repo:owner/a']);
  });

  it('names the job\'s project\'s month budget, by UTC month (issue #3022 part 14)', () => {
    const m = month({ projects: { 'billing': { tokens: 0, costUsd: 9 } } });
    const input = { job: { ...job(0, {}), project: 'billing' }, day: day(), month: m, caps: caps({ projectMonthCostUsd: 10 }) };
    const r = budgetCrossings(rule, input);
    expect(r.crossings.map((c) => [c.subject, c.key, c.text])).toEqual([
      ['project:billing', 'budget|projectMonthCostUsd|project:billing|2026-12|80', 'The jobs of the project billing reached 80% of its month\'s cost budget in 2026-12 (UTC): $9.00 of $10.00.'],
    ]);
    expect(r.bases).toEqual(expect.arrayContaining(['budget|projectMonthTokens|project:billing', 'budget|projectMonthCostUsd|project:billing']));
    // A job of no project, or no month read, does not look at a project's month.
    expect(budgetCrossings(rule, { ...input, job: job(0, {}) }).bases.some((b) => b.includes('project'))).toBe(false);
    const { month: _read, ...noMonth } = input;
    expect(budgetCrossings(rule, noMonth).bases.some((b) => b.includes('project'))).toBe(false);
    // A project can span repositories: a rule of one repository does not look at it.
    const mine = { ...rule, id: 'a', scope: { kind: 'repo' as const, repo: 'owner/a' } };
    expect(budgetCrossings(mine, input).crossings).toEqual([]);
  });

  it('names an account\'s day budget by a short hash of the account, never the account itself (part 15)', () => {
    const accounts = [{ account: 'a@x.example', day: '2026-12-02', used: 8.5, cap: 10 }, { account: 'machine:m', day: '2026-12-02', used: 1, cap: 10 }];
    const r = budgetCrossings(rule, { day: day(), caps: caps({}), accounts });
    const hash = accountLabel('a@x.example');
    expect(r.crossings.map((c) => [c.subject, c.budget, c.key, c.text, c.used, c.cap, c.unit])).toEqual([
      [`account:${hash}`, 'accountDayCostUsd', `budget|accountDayCostUsd|account:${hash}|2026-12-02|80`, `The jobs of account ${hash} reached 80% of its day budget on 2026-12-02 (UTC): $8.50 of $10.00.`, 8.5, 10, 'USD'],
    ]);
    // Both accounts are looked at: an open alert of the one under every threshold clears.
    expect(r.bases).toEqual(expect.arrayContaining([`budget|accountDayCostUsd|account:${hash}`, `budget|accountDayCostUsd|account:${accountLabel('machine:m')}`]));
    expect(JSON.stringify(r)).not.toContain('x.example');
    // Two usage sources of one account: one alert, at the highest share.
    const twice = budgetCrossings(rule, { day: day(), caps: caps({}), accounts: [accounts[0]!, { ...accounts[0]!, cap: 8 }] });
    expect(twice.crossings.map((c) => c.threshold)).toEqual([100]);
    // A rule of one repository does not look at an account's budget: the account's jobs are of every repository.
    expect(budgetCrossings({ ...rule, id: 'a', scope: { kind: 'repo', repo: 'owner/a' } }, { day: day(), caps: caps({}), accounts }).bases.some((b) => b.includes('account'))).toBe(false);
  });

  it('a rule of one repository looks only at that repository', () => {
    const mine = { ...rule, id: 'a', scope: { kind: 'repo' as const, repo: 'owner/a' } };
    const d = day({ total: { tokens: 1000, costUsd: 0 }, repos: { 'owner/b': { tokens: 1000, costUsd: 0 } } });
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
