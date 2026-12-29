// The financials' budget view (issue #3022 part 3): each token cap of the token budget that is on, against what it counts
// now — a running job's tokens since its run began or since it was let go on, today's and this month's tokens in all and per
// repository —, with its share, whether it is reached, and for a month cap a run-rate forecast to the month's end. Pure.
import { describe, expect, it } from 'vitest';
import { budgetUses } from '../../src/domain/financials-budgets.ts';
import { DEFAULT_TOKEN_BUDGET } from '../../src/domain/token-budget.ts';

const now = new Date('2026-10-11T00:00:00.000Z'); // 10 days of 31 gone
const day = { day: '2026-10-11', total: { tokens: 500 }, repos: { 'owner/a': { tokens: 500 } } };
const month = { month: '2026-10', total: { tokens: 10_000 }, repos: { 'owner/a': { tokens: 6000 }, 'owner/b': { tokens: 4000 } } };
const running = [
  { jobId: 'j1', title: 'Paint the shed', repo: 'owner/a', spend: { tokens: 900 } },
  { jobId: 'j2', repo: 'owner/b', spend: { tokens: 1500 }, from: { tokens: 1000 } },
];

describe('the budget view (issue #3022 part 3)', () => {
  it('shows nothing while every cap is off', () => {
    expect(budgetUses({ budget: DEFAULT_TOKEN_BUDGET, now, day, month, running })).toEqual([]);
  });

  it('shows each running job against a job cap, counted from where it was let go on', () => {
    const uses = budgetUses({ budget: { ...DEFAULT_TOKEN_BUDGET, jobTokens: 1000 }, now, day, month, running });
    expect(uses).toEqual([
      { cap: 'jobTokens', window: 'job', key: 'j1', title: 'Paint the shed', repo: 'owner/a', limit: 1000, used: 900, share: 0.9, reached: false },
      { cap: 'jobTokens', window: 'job', key: 'j2', repo: 'owner/b', limit: 1000, used: 500, share: 0.5, reached: false },
    ]);
  });

  it('shows the day caps against today, in all and per repository', () => {
    const uses = budgetUses({ budget: { ...DEFAULT_TOKEN_BUDGET, dayTokens: 500, repoDayTokens: 1000 }, now, day, month, running: [] });
    expect(uses).toEqual([
      { cap: 'dayTokens', window: 'day', key: 'all', period: '2026-10-11', limit: 500, used: 500, share: 1, reached: true },
      { cap: 'repoDayTokens', window: 'day', key: 'owner/a', repo: 'owner/a', period: '2026-10-11', limit: 1000, used: 500, share: 0.5, reached: false },
    ]);
  });

  it('shows the month caps against this month, with a run-rate forecast to its end', () => {
    const uses = budgetUses({ budget: { ...DEFAULT_TOKEN_BUDGET, monthTokens: 50_000, repoMonthTokens: 4000 }, now, day, month, running: [] });
    expect(uses.map((u) => [u.cap, u.key, u.used, u.share, u.reached])).toEqual([
      ['repoMonthTokens', 'owner/a', 6000, 1.5, true],
      ['repoMonthTokens', 'owner/b', 4000, 1, true],
      ['monthTokens', 'all', 10_000, 0.2, false],
    ]);
    expect(uses[2]).toMatchObject({ period: '2026-10', forecast: { method: 'run_rate', used: 10_000, elapsedDays: 10, days: 31, forecastUsed: 31_000 } });
  });
});

describe('the month budgets per project in the budget view (issue #3022 part 10)', () => {
  it('shows each project\'s month cap against its tokens this month, with a run-rate forecast', () => {
    const byProject = { ...month, projects: { shed: { tokens: 7000 }, 'owner/b': { tokens: 3000 } } };
    const uses = budgetUses({ budget: { ...DEFAULT_TOKEN_BUDGET, projectMonthTokens: 3500 }, now, day, month: byProject, running: [] });
    expect(uses.map((u) => [u.cap, u.key, u.project, u.used, u.share, u.reached])).toEqual([
      ['projectMonthTokens', 'shed', 'shed', 7000, 2, true],
      ['projectMonthTokens', 'owner/b', 'owner/b', 3000, 3000 / 3500, false],
    ]);
    expect(uses[0]).toMatchObject({ window: 'month', period: '2026-10', forecast: { method: 'run_rate', used: 7000, elapsedDays: 10, days: 31 } });
    expect(uses[0]!.repo).toBeUndefined();
  });

  it('shows none while the month\'s tokens name no project', () => {
    expect(budgetUses({ budget: { ...DEFAULT_TOKEN_BUDGET, projectMonthTokens: 8 }, now, day, month, running: [] })).toEqual([]);
  });
});
