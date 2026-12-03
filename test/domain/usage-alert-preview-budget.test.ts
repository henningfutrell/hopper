// The "would have fired" preview of a budget rule (issue #3023, part 32): replayed at each time a job made a model call,
// as at a checkpoint of that job, with the caps as they are now: the job's spend from its first call, the UTC day's and
// the repository's day, and the month's, the repository's month and the project's month when a month cap is on. Pure.
import { describe, expect, it } from 'vitest';
import { DEFAULT_TOKEN_BUDGET, type TokenBudgetSettings } from '../../src/domain/token-budget.ts';
import { previewBudget, type BudgetReplay } from '../../src/domain/usage-alert-preview-budget.ts';
import type { ReplayCall } from '../../src/domain/usage-events.ts';
import type { BudgetAlertRule } from '../../src/domain/usage-alerts.ts';

const NOW = Date.parse('2026-12-02T10:00:00.000Z');
const iso = (minutesAgo: number): string => new Date(NOW - minutesAgo * 60_000).toISOString();
const range = (minutes: number) => ({ from: iso(minutes), to: iso(0) });
const RULE: BudgetAlertRule = { id: 'budget', kind: 'budget', on: true, severity: 'warning', scope: { kind: 'all' }, thresholds: [50, 100], cooldownMinutes: 0, dailyCap: 20 };
const call = (jobId: string, ago: number, tokens: number, costUsd = 0): ReplayCall =>
  ({ jobId, id: `${jobId}-${ago}`, at: iso(ago), model: 'claude-opus-5-5', tokens, costUsd, retries: 0, input: tokens, output: 0, cacheRead: 0, cacheWrite: 0 });
const caps = (c: Partial<TokenBudgetSettings>): TokenBudgetSettings => ({ ...DEFAULT_TOKEN_BUDGET, ...c });
const replay = (r: Partial<BudgetReplay>): BudgetReplay => ({ repoOf: () => undefined, capsOf: () => caps({}), caps: caps({}), before: () => ({ tokens: 0, costUsd: 0 }), month: false, ...r });

describe('previewBudget (issue #3023, part 32)', () => {
  it('raises a job budget alert at the call that reaches each share, the higher share in place of the lower', () => {
    const calls = [call('j1', 50, 400), call('j1', 40, 200), call('j1', 30, 500)];
    const p = previewBudget(RULE, calls, replay({ capsOf: () => caps({ jobTokens: 1_000 }) }), range(60));
    expect(p).toMatchObject({ rule: 'budget', kind: 'budget', previewed: true, raised: 2 });
    expect(p.alerts.map((a) => [a.raisedAt, a.clearedAt, a.cleared, a.threshold, a.used, a.subject])).toEqual([
      [iso(30), undefined, undefined, 100, 1_100, 'job:j1'],
      [iso(40), iso(30), 'superseded', 50, 600, 'job:j1'],
    ]);
    expect(p.alerts[1]!.text).toBe('The job reached 50% of its token budget: 600 of 1,000 tokens.');
  });

  it('counts a job\'s spend before the calls read', () => {
    const p = previewBudget(RULE, [call('j1', 30, 100)], replay({ capsOf: () => caps({ jobTokens: 1_000 }), before: () => ({ tokens: 450, costUsd: 0 }) }), range(60));
    expect(p.alerts.map((a) => [a.threshold, a.used])).toEqual([[50, 550]]);
  });

  it('sums every job\'s calls of the UTC day and of each repository, and starts again on the next day', () => {
    const DAY = 'T00:00:00.000Z', d1 = '2026-12-01', d2 = '2026-12-02';
    const at = (day: string, hour: number, jobId: string, tokens: number): ReplayCall => ({ ...call(jobId, 0, tokens), id: `${jobId}-${day}-${hour}`, at: new Date(Date.parse(`${day}${DAY}`) + hour * 3_600_000).toISOString() });
    const calls = [at(d1, 20, 'j1', 300), at(d1, 21, 'j2', 300), at(d2, 1, 'j1', 300)];
    const repoOf = (id: string): string => (id === 'j1' ? 'owner/a' : 'owner/b');
    const p = previewBudget(RULE, calls, replay({ repoOf, caps: caps({ dayTokens: 1_000, repoDayTokens: 500 }) }), { from: `${d1}T12:00:00.000Z`, to: `${d2}T09:00:00.000Z` });
    expect(p.alerts.reverse().map((a) => [a.subject, a.threshold, a.used, a.raisedAt.slice(0, 13), a.cleared])).toEqual([
      ['repo:owner/a', 50, 300, '2026-12-01T20', 'under'],
      ['day', 50, 600, '2026-12-01T21', 'under'],
      ['repo:owner/b', 50, 300, '2026-12-01T21', undefined],
      ['repo:owner/a', 50, 300, '2026-12-02T01', undefined],
    ]);
  });

  it('looks at the month, a repository\'s month and a project\'s month only when a month cap is on', () => {
    const calls = [call('j1', 30, 600)];
    const r = { repoOf: () => 'owner/a', projectOf: () => 'apollo', caps: caps({ monthTokens: 1_000, repoMonthTokens: 1_000, projectMonthTokens: 1_000 }) };
    expect(previewBudget(RULE, calls, replay({ ...r, month: false }), range(60)).raised).toBe(0);
    const p = previewBudget(RULE, calls, replay({ ...r, month: true }), range(60));
    expect(p.alerts.map((a) => a.subject).sort()).toEqual(['month', 'project:apollo', 'repo:owner/a']);
    expect(p.alerts.find((a) => a.subject === 'month')!.text).toBe('The jobs reached 50% of the month\'s token budget in 2026-12 (UTC): 600 of 1,000 tokens.');
  });

  it('counts the cost to the cent, and a repository rule looks at its repository\'s jobs only', () => {
    const rule: BudgetAlertRule = { ...RULE, scope: { kind: 'repo', repo: 'owner/a' } };
    const calls = [call('j1', 30, 10, 0.3), call('j1', 20, 10, 0.25), call('j2', 10, 10, 5)];
    const repoOf = (id: string): string => (id === 'j1' ? 'owner/a' : 'owner/b');
    const p = previewBudget(rule, calls, replay({ repoOf, capsOf: () => caps({ jobCostUsd: 1 }), caps: caps({ dayCostUsd: 1 }) }), range(60));
    expect(p.alerts.map((a) => [a.subject, a.threshold, a.used, a.unit])).toEqual([['job:j1', 50, 0.55, 'USD']]);
  });

  it('gives a job that is gone no job budget, and replays only the calls in the range', () => {
    const calls = [call('j1', 70, 900), call('j2', 30, 100)];
    const p = previewBudget(RULE, calls, replay({ capsOf: (id) => (id === 'j1' ? caps({ jobTokens: 1_000 }) : undefined), caps: caps({ dayTokens: 1_000 }) }), range(60));
    // j1's call is before the range: it counts in the day, and raises nothing at its own time.
    expect(p.alerts.map((a) => [a.subject, a.threshold, a.raisedAt])).toEqual([['day', 100, iso(30)]]);
  });
});
