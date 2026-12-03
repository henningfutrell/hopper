// The financials' budget view (issue #3022 part 3): each cap of the token budget that is on, against what it counts now —
// a running job's spend since its run began or since it was let go on, today's and this month's spend in all and per
// repository —, with its share, whether it is reached, and for a month cap a run-rate forecast to the month's end. Pure.
// Part 8: each usage source's account day budget (issue #2966) against its account's spend today.
import { describe, expect, it } from 'vitest';
import { budgetUses } from '../../src/domain/financials-budgets.ts';
import { DEFAULT_TOKEN_BUDGET } from '../../src/domain/token-budget.ts';

const now = new Date('2026-10-11T00:00:00.000Z'); // 10 days of 31 gone
const day = { day: '2026-10-11', total: { tokens: 500, costUsd: 1 }, repos: { 'owner/a': { tokens: 500, costUsd: 1 } } };
const month = { month: '2026-10', total: { tokens: 10_000, costUsd: 20 }, repos: { 'owner/a': { tokens: 6000, costUsd: 15 }, 'owner/b': { tokens: 4000, costUsd: 5 } } };
const running = [
  { jobId: 'j1', title: 'Paint the shed', repo: 'owner/a', spend: { tokens: 900, costUsd: 3 } },
  { jobId: 'j2', repo: 'owner/b', spend: { tokens: 1500, costUsd: 4 }, from: { tokens: 1000, costUsd: 2 } },
];

describe('the budget view (issue #3022 part 3)', () => {
  it('shows nothing while every cap is off', () => {
    expect(budgetUses({ budget: DEFAULT_TOKEN_BUDGET, now, day, month, running })).toEqual([]);
  });

  it('shows each running job against a job cap, counted from where it was let go on', () => {
    const uses = budgetUses({ budget: { ...DEFAULT_TOKEN_BUDGET, jobTokens: 1000 }, now, day, month, running });
    expect(uses).toEqual([
      { cap: 'jobTokens', window: 'job', key: 'j1', title: 'Paint the shed', repo: 'owner/a', unit: 'tokens', limit: 1000, used: 900, share: 0.9, reached: false },
      { cap: 'jobTokens', window: 'job', key: 'j2', repo: 'owner/b', unit: 'tokens', limit: 1000, used: 500, share: 0.5, reached: false },
    ]);
  });

  it('shows the day caps against today, in all and per repository', () => {
    const uses = budgetUses({ budget: { ...DEFAULT_TOKEN_BUDGET, dayCostUsd: 1, repoDayTokens: 1000 }, now, day, month, running: [] });
    expect(uses).toEqual([
      { cap: 'dayCostUsd', window: 'day', key: 'all', period: '2026-10-11', unit: 'USD', limit: 1, used: 1, share: 1, reached: true },
      { cap: 'repoDayTokens', window: 'day', key: 'owner/a', repo: 'owner/a', period: '2026-10-11', unit: 'tokens', limit: 1000, used: 500, share: 0.5, reached: false },
    ]);
  });

  it('shows the month caps against this month, with a run-rate forecast to its end', () => {
    const uses = budgetUses({ budget: { ...DEFAULT_TOKEN_BUDGET, monthCostUsd: 100, repoMonthCostUsd: 10 }, now, day, month, running: [] });
    expect(uses.map((u) => [u.cap, u.key, u.used, u.share, u.reached])).toEqual([
      ['repoMonthCostUsd', 'owner/a', 15, 1.5, true],
      ['repoMonthCostUsd', 'owner/b', 5, 0.5, false],
      ['monthCostUsd', 'all', 20, 0.2, false],
    ]);
    expect(uses[2]).toMatchObject({ period: '2026-10', forecast: { method: 'run_rate', used: 20, elapsedDays: 10, days: 31, forecastUsed: 62 } });
  });
});

describe('the account day budgets in the budget view (issue #3022 part 8)', () => {
  const accountDays = [
    { source: 'claude-team', account: 'team@example.com', day: '2026-10-11', limit: 50, used: 60 },
    { source: 'claude-solo', day: '2026-10-11', limit: 20, used: 5 },
  ];

  it('shows each usage source\'s account day budget against its account\'s spend today, with every token budget cap off', () => {
    expect(budgetUses({ budget: DEFAULT_TOKEN_BUDGET, now, day, month, running: [], accountDays })).toEqual([
      { cap: 'accountDayCostUsd', window: 'day', key: 'claude-team', source: 'claude-team', account: 'team@example.com', period: '2026-10-11', unit: 'USD', limit: 50, used: 60, share: 1.2, reached: true },
      { cap: 'accountDayCostUsd', window: 'day', key: 'claude-solo', source: 'claude-solo', period: '2026-10-11', unit: 'USD', limit: 20, used: 5, share: 0.25, reached: false },
    ]);
  });

  it('sorts them with the token budget caps, the nearest to its cap first', () => {
    const uses = budgetUses({ budget: { ...DEFAULT_TOKEN_BUDGET, dayCostUsd: 2 }, now, day, month, running: [], accountDays });
    expect(uses.map((u) => [u.cap, u.key])).toEqual([['accountDayCostUsd', 'claude-team'], ['dayCostUsd', 'all'], ['accountDayCostUsd', 'claude-solo']]);
  });
});

describe('the month budgets per project in the budget view (issue #3022 part 10)', () => {
  it('shows each project\'s month cap against its spend this month, with a run-rate forecast', () => {
    const byProject = { ...month, projects: { shed: { tokens: 7000, costUsd: 16 }, 'owner/b': { tokens: 3000, costUsd: 4 } } };
    const uses = budgetUses({ budget: { ...DEFAULT_TOKEN_BUDGET, projectMonthCostUsd: 8 }, now, day, month: byProject, running: [] });
    expect(uses.map((u) => [u.cap, u.key, u.project, u.used, u.share, u.reached])).toEqual([
      ['projectMonthCostUsd', 'shed', 'shed', 16, 2, true],
      ['projectMonthCostUsd', 'owner/b', 'owner/b', 4, 0.5, false],
    ]);
    expect(uses[0]).toMatchObject({ window: 'month', period: '2026-10', unit: 'USD', forecast: { method: 'run_rate', used: 16, elapsedDays: 10, days: 31 } });
    expect(uses[0]!.repo).toBeUndefined();
  });

  it('shows none while the month\'s spend names no project', () => {
    expect(budgetUses({ budget: { ...DEFAULT_TOKEN_BUDGET, projectMonthTokens: 8 }, now, day, month, running: [] })).toEqual([]);
  });
});
