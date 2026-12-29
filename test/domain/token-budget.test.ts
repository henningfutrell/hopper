// Issue #2302, part 3: the token budget. A job whose token use since its run began — or since a person let it go on past
// its budget — reaches the user's per-job cap, in tokens, is paused. Pure.
import { describe, expect, it } from 'vitest';
import { budgetNear, budgetReached, dayBudgetHold, dayBudgetOn, daySpendOf, monthBudgetHold, monthBudgetOn, monthSpendOf, spendOf, tokenBudgetOf, DEFAULT_TOKEN_BUDGET, type TokenBudgetSettings } from '../../src/domain/token-budget.ts';
import type { TokenLedgerEntry, TokenTotals } from '../../src/domain/token-usage.ts';

const totals = (o: Partial<TokenTotals>): TokenTotals => ({ turns: 1, input: 0, output: 0, cacheRead: 0, cacheWrite: 0, ...o });

describe('the token budget (issue #2302, part 3)', () => {
  it('counts every token, as the ledger views do', () => {
    expect(spendOf(totals({ input: 1, output: 2, cacheRead: 30, cacheWrite: 400 }))).toEqual({ tokens: 433 });
  });

  it('is off by default: no cap is reached', () => {
    expect(DEFAULT_TOKEN_BUDGET).toEqual({ jobTokens: 0, dayTokens: 0, repoDayTokens: 0, monthTokens: 0, repoMonthTokens: 0, projectMonthTokens: 0 });
    expect(budgetReached({ tokens: 1e12 }, undefined, DEFAULT_TOKEN_BUDGET)).toBeUndefined();
  });

  it('is reached at the token cap, and says so in plain words', () => {
    const s = { ...DEFAULT_TOKEN_BUDGET, jobTokens: 1_000_000 };
    expect(budgetReached({ tokens: 999_999 }, undefined, s)).toBeUndefined();
    expect(budgetReached({ tokens: 1_000_000 }, undefined, s)).toBe('Paused: the job used 1,000,000 tokens, its token budget is 1,000,000 tokens.');
    expect(budgetNear({ tokens: 799_999 }, undefined, s)).toBe(false);
    expect(budgetNear({ tokens: 800_000 }, undefined, s)).toBe(true);
  });

  it('counts from where a person let the job go on: each go-on gives a whole budget again', () => {
    const s = { ...DEFAULT_TOKEN_BUDGET, jobTokens: 100 };
    const from = { tokens: 150 };
    expect(budgetReached({ tokens: 249 }, from, s)).toBeUndefined();
    expect(budgetReached({ tokens: 250 }, from, s)).toBe('Paused: the job used 100 tokens since it was let go on, its token budget is 100 tokens.');
  });

  it('reads the stored setting, or the default; a setting stored before the day caps has them off', () => {
    expect(tokenBudgetOf(undefined)).toEqual(DEFAULT_TOKEN_BUDGET);
    expect(tokenBudgetOf({ jobTokens: 5 } as TokenBudgetSettings)).toEqual({ ...DEFAULT_TOKEN_BUDGET, jobTokens: 5 });
  });

  // Issue #3499: the hopper works out no cost. A setting stored with dollar caps, until the migration rewrites it, reads
  // as its token caps alone, and its dollar caps hold nothing.
  it('leaves out the dollar caps of a setting stored before issue #3499', () => {
    const kept = { jobTokens: 5, jobCostUsd: 2, dayCostUsd: 1, monthCostUsd: 3 } as unknown as TokenBudgetSettings;
    const s = tokenBudgetOf(kept);
    expect(s).toEqual({ ...DEFAULT_TOKEN_BUDGET, jobTokens: 5 });
    expect(dayBudgetOn(tokenBudgetOf({ dayCostUsd: 1 } as unknown as TokenBudgetSettings))).toBe(false);
    expect(monthBudgetOn(tokenBudgetOf({ monthCostUsd: 1 } as unknown as TokenBudgetSettings))).toBe(false);
  });
});

// Part 5: the day budgets. What the user's jobs spent on one UTC day, in all and per repository, as the ledger's `day`
// group counts it (the day of a session's last counted message); a waiting job is held while a day cap is reached.
const entry = (jobId: string, last: string, o: Partial<TokenLedgerEntry> = {}): TokenLedgerEntry => ({
  jobId, session: `s-${jobId}`, model: 'claude-opus-5-5', readAt: last, last, turns: 1, input: 0, output: 0, cacheRead: 0, cacheWrite: 0, ...o,
});
const repos: Record<string, string> = { a: 'owner/a', b: 'owner/b' };

describe('the day budgets (issue #2302, part 5)', () => {
  const day = '2026-10-21';
  const spend = daySpendOf([
    entry('a', '2026-10-21T01:00:00.000Z', { output: 1000, cacheRead: 600 }),
    entry('b', '2026-10-21T23:59:59.000Z', { input: 400 }),
    entry('c', '2026-10-21T12:00:00.000Z', { input: 5 }),
    entry('a', '2026-10-20T23:59:59.000Z', { input: 1_000_000 }),
  ], day, (id) => repos[id]);

  it('sums the day\'s spend in all and per repository; other days do not count', () => {
    expect(spend.day).toBe(day);
    expect(spend.total.tokens).toBe(2005);
    expect(spend.repos['owner/a']!.tokens).toBe(1600);
    expect(spend.repos['owner/b']!.tokens).toBe(400);
    expect(spend.total).toEqual({ tokens: 2005 });
  });

  it('holds no job while the day caps are off', () => {
    expect(dayBudgetHold('owner/a', spend, DEFAULT_TOKEN_BUDGET)).toBeUndefined();
    expect(dayBudgetHold('owner/a', spend, { ...DEFAULT_TOKEN_BUDGET, jobTokens: 1 })).toBeUndefined();
  });

  it('holds every waiting job once the day\'s spend reaches the day cap, and says when it goes on', () => {
    const s = { ...DEFAULT_TOKEN_BUDGET, dayTokens: 2005 };
    const why = 'Held by the token budget: the jobs used the day\'s token budget of 2,005 tokens on 2026-10-21 (UTC). No job starts or goes on until the next UTC day, or until an admin raises the budget.';
    expect(dayBudgetHold('owner/a', spend, s)).toBe(why);
    expect(dayBudgetHold(undefined, spend, s)).toBe(why);
    expect(dayBudgetHold('owner/a', spend, { ...s, dayTokens: 2006 })).toBeUndefined();
  });

  it('holds only the jobs of a repository whose day\'s spend reaches the repository cap', () => {
    const s = { ...DEFAULT_TOKEN_BUDGET, repoDayTokens: 1000 };
    expect(dayBudgetHold('owner/a', spend, s)).toBe('Held by the token budget: the jobs of owner/a used its day\'s token budget of 1,000 tokens on 2026-10-21 (UTC). No job of owner/a starts or goes on until the next UTC day, or until an admin raises the budget.');
    expect(dayBudgetHold('owner/b', spend, s)).toBeUndefined();
    expect(dayBudgetHold('owner/new', spend, s)).toBeUndefined();
    expect(dayBudgetHold(undefined, spend, s)).toBeUndefined();
  });
});

// Issue #3022 part 3: the month budgets. What the user's jobs spent in one UTC calendar month, in all and per repository;
// a waiting job is held while a month cap is reached, as a day cap holds it.
describe('the month budgets (issue #3022 part 3)', () => {
  const spend = monthSpendOf([
    entry('a', '2026-10-01T00:00:00.000Z', { output: 1000 }),
    entry('b', '2026-10-31T23:59:59.000Z', { input: 400 }),
    entry('a', '2026-09-30T23:59:59.000Z', { input: 1_000_000 }),
    entry('b', '2026-11-01T00:00:00.000Z', { input: 1_000_000 }),
  ], '2026-10', (id) => repos[id]);

  it('sums the month\'s spend in all and per repository; other months do not count', () => {
    expect(spend.month).toBe('2026-10');
    expect(spend.total.tokens).toBe(1400);
    expect(spend.repos['owner/a']!.tokens).toBe(1000);
    expect(spend.repos['owner/b']!.tokens).toBe(400);
  });

  it('is on only with a month cap', () => {
    expect(monthBudgetOn(DEFAULT_TOKEN_BUDGET)).toBe(false);
    expect(monthBudgetOn({ ...DEFAULT_TOKEN_BUDGET, dayTokens: 5 })).toBe(false);
    expect(monthBudgetOn({ ...DEFAULT_TOKEN_BUDGET, repoMonthTokens: 5 })).toBe(true);
    expect(monthBudgetHold('owner/a', spend, { ...DEFAULT_TOKEN_BUDGET, dayTokens: 1 })).toBeUndefined();
  });

  it('holds every waiting job once the month\'s spend reaches the month cap, and says when it goes on', () => {
    const why = 'Held by the token budget: the jobs used the month\'s token budget of 1,400 tokens in 2026-10 (UTC). No job starts or goes on until the next UTC month, or until an admin raises the budget.';
    expect(monthBudgetHold('owner/b', spend, { ...DEFAULT_TOKEN_BUDGET, monthTokens: 1400 })).toBe(why);
    expect(monthBudgetHold(undefined, spend, { ...DEFAULT_TOKEN_BUDGET, monthTokens: 1400 })).toBe(why);
    expect(monthBudgetHold('owner/b', spend, { ...DEFAULT_TOKEN_BUDGET, monthTokens: 1401 })).toBeUndefined();
  });

  it('holds only the jobs of a repository whose month\'s spend reaches the repository cap', () => {
    const s = { ...DEFAULT_TOKEN_BUDGET, repoMonthTokens: 1000 };
    expect(monthBudgetHold('owner/a', spend, s)).toBe('Held by the token budget: the jobs of owner/a used its month\'s token budget of 1,000 tokens in 2026-10 (UTC). No job of owner/a starts or goes on until the next UTC month, or until an admin raises the budget.');
    expect(monthBudgetHold('owner/b', spend, s)).toBeUndefined();
    expect(monthBudgetHold(undefined, spend, s)).toBeUndefined();
  });
});

// Issue #3022 part 10: the month budgets per project. A project is the job's usage attribution (issue #3021): a named
// project, else its repository. What each project's jobs spent this UTC month holds the waiting jobs of that project.
describe('the month budgets per project (issue #3022 part 10)', () => {
  const projects: Record<string, string> = { a: 'shed', b: 'shed', c: 'owner/c' };
  const spend = monthSpendOf([
    entry('a', '2026-10-01T00:00:00.000Z', { output: 1000 }),
    entry('b', '2026-10-31T23:59:59.000Z', { input: 400 }),
    entry('c', '2026-10-02T00:00:00.000Z', { input: 300 }),
    entry('a', '2026-09-30T23:59:59.000Z', { input: 1_000_000 }),
  ], '2026-10', (id) => repos[id], (id) => projects[id]);

  it('sums the month\'s spend per project; with no project reader, none', () => {
    expect(spend.projects).toEqual({ shed: { tokens: 1400 }, 'owner/c': { tokens: 300 } });
    expect(monthSpendOf([], '2026-10', () => undefined).projects).toEqual({});
  });

  it('is on with a project cap', () => {
    expect(monthBudgetOn({ ...DEFAULT_TOKEN_BUDGET, projectMonthTokens: 5 })).toBe(true);
  });

  it('holds only the jobs of a project whose month\'s spend reaches the project cap', () => {
    const s = { ...DEFAULT_TOKEN_BUDGET, projectMonthTokens: 1000 };
    expect(monthBudgetHold('owner/b', spend, s, 'shed')).toBe('Held by the token budget: the jobs of the project shed used its month\'s token budget of 1,000 tokens in 2026-10 (UTC). No job of shed starts or goes on until the next UTC month, or until an admin raises the budget.');
    expect(monthBudgetHold('owner/c', spend, s, 'owner/c')).toBeUndefined();
    expect(monthBudgetHold('owner/b', spend, s)).toBeUndefined();
    expect(monthBudgetHold('owner/b', spend, s, 'new')).toBeUndefined();
  });

  it('says the repository cap first when both are reached', () => {
    const s = { ...DEFAULT_TOKEN_BUDGET, projectMonthTokens: 1000, repoMonthTokens: 300 };
    expect(monthBudgetHold('owner/b', spend, s, 'shed')).toMatch(/^Held by the token budget: the jobs of owner\/b used/);
  });
});
