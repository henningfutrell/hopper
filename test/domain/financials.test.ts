// The financials (issue #3022): the token ledger read over a range, pure. Ranges, rows against the period before, the
// run-rate forecast, the tokens of a merged pull request with their spread, the oversized jobs, cache shifts, the CSV.
import { describe, expect, it } from 'vitest';
import { cacheShifts, financialCsv, financialRange, financialRows, forecastOf, oversizedJobs, runRate, spreadOf, unitTokens, type FinancialJobFacts } from '../../src/domain/financials.ts';
import type { TokenLedgerEntry } from '../../src/domain/token-usage.ts';

const NOW = new Date('2026-12-11T12:00:00.000Z');
const row = (jobId: string, at: string, o: Partial<TokenLedgerEntry> = {}): TokenLedgerEntry => ({
  jobId, session: `s-${jobId}`, model: 'claude-opus-5-5', readAt: at, last: at, turns: 1, input: 1000, output: 1000, cacheRead: 0, cacheWrite: 0, ...o,
});
const FACTS: Record<string, FinancialJobFacts> = {
  a: { repo: 'octo/shed', kind: 'code', size: 'small', tier: 'strong', title: 'Paint the shed' },
  b: { repo: 'octo/barn', kind: 'research', size: 'large', tier: 'strong' },
  c: { repo: 'octo/shed', kind: 'tend', size: 'small', tier: 'cheap' },
};
const facts = (id: string): FinancialJobFacts | undefined => FACTS[id];

describe('the financials (issue #3022)', () => {
  it('names a range and the period before it', () => {
    expect(financialRange('month', NOW)).toEqual({ range: 'month', from: '2026-12-01T00:00:00.000Z', to: '2027-01-01T00:00:00.000Z', days: 31, previous: { from: '2026-11-01T00:00:00.000Z', to: '2026-12-01T00:00:00.000Z', days: 30 } });
    expect(financialRange('day', NOW)).toMatchObject({ from: '2026-12-11T00:00:00.000Z', to: '2026-12-12T00:00:00.000Z', days: 1, previous: { from: '2026-12-10T00:00:00.000Z' } });
    expect(financialRange('week', NOW)).toMatchObject({ from: '2026-12-05T00:00:00.000Z', to: '2026-12-12T00:00:00.000Z', days: 7, previous: { from: '2026-11-28T00:00:00.000Z', days: 7 } });
    expect(financialRange('custom', NOW, { from: '2026-11-01', to: '2026-11-10' })).toMatchObject({ from: '2026-11-01T00:00:00.000Z', to: '2026-11-11T00:00:00.000Z', days: 10, previous: { from: '2026-10-22T00:00:00.000Z', days: 10 } });
    expect(financialRange('custom', NOW, { from: '2026-11-10', to: '2026-11-01' })).toBeUndefined();
    expect(financialRange('custom', NOW)).toBeUndefined();
  });

  it('sums the tokens per group against the same group before, the most tokens first, with shares that sum to the whole', () => {
    const r = financialRange('month', NOW)!;
    const current = [row('a', '2026-12-02T00:00:00.000Z'), row('b', '2026-12-03T00:00:00.000Z', { output: 3000 }), row('c', '2026-12-04T00:00:00.000Z')];
    const previous = [row('a', '2026-11-20T00:00:00.000Z')];
    const rows = financialRows(current, previous, 'repo', facts, r, NOW);
    // Both used 4000 tokens: the tie goes by key.
    expect(rows.map((x) => [x.key, x.jobs, x.tokens])).toEqual([['octo/barn', 1, 4000], ['octo/shed', 2, 4000]]);
    expect(rows.reduce((s, x) => s + x.share, 0)).toBeCloseTo(1, 9);
    const shed = rows.find((x) => x.key === 'octo/shed')!;
    expect(shed).toMatchObject({ tokens: 4000, previousTokens: 2000, share: 0.5 });
    expect(shed.change).toBeCloseTo(1, 9);
    expect(rows.find((x) => x.key === 'octo/barn')!.change).toBeUndefined();
    expect(shed).not.toHaveProperty('costUsd');
    // Ten and a half days of thirty-one: the forecast is the run rate of the tokens, with its inputs.
    expect(shed.forecast).toMatchObject({ method: 'run_rate', usedTokens: 4000, elapsedDays: 10.5, days: 31 });
    expect(shed.forecast!.forecastTokens).toBeCloseTo((4000 / 10.5) * 31, 9);
    expect(financialRows(current, [], 'day', facts, r, NOW)[0]!.forecast).toBeUndefined();
    expect(financialRows(current, [], 'tier', facts, r, NOW).map((x) => x.key)).toEqual(['strong', 'cheap']);
    expect(financialRows([row('z', '2026-12-02T00:00:00.000Z')], [], 'kind', facts, r, NOW)[0]!.key).toBe('(none)');
  });

  it('forecasts a range that has passed as what it used, and by the trailing average', () => {
    const r = financialRange('custom', NOW, { from: '2026-11-01', to: '2026-11-30' })!;
    expect(runRate(12, r, NOW)).toEqual({ method: 'run_rate', usedTokens: 12, elapsedDays: 30, days: 30, forecastTokens: 12 });
    const month = financialRange('month', NOW)!;
    expect(forecastOf({ method: 'trailing_average', trailingDays: 7, trailingTokens: 700 }, 1000, month, NOW)).toEqual({
      method: 'trailing_average', usedTokens: 1000, elapsedDays: 10.5, days: 31, trailingDays: 7, trailingTokens: 700, forecastTokens: 1000 + 100 * 20.5,
    });
  });

  it('spreads the tokens of merged pull requests: mean, median and worst decile, per group', () => {
    expect(spreadOf([])).toBeUndefined();
    expect(spreadOf([4, 1, 3, 2])).toEqual({ count: 4, mean: 2.5, median: 2.5, worstDecile: 4 });
    expect(spreadOf([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 100])).toMatchObject({ median: 6, worstDecile: 10 });
    const merged = [
      { pullRequest: 'pr/1', entries: [row('a', '2026-12-02T00:00:00.000Z'), row('c', '2026-12-02T00:00:00.000Z')] },
      { pullRequest: 'pr/2', entries: [row('b', '2026-12-03T00:00:00.000Z')] },
    ];
    expect(unitTokens(merged, facts)).toEqual([{ key: 'all', count: 2, mean: 3000, median: 3000, worstDecile: 4000 }]);
    expect(unitTokens(merged, facts, 'kind').map((u) => [u.key, u.count])).toEqual([['code', 1], ['research', 1], ['tend', 1]]);
  });

  it('lists the small jobs on the strong tier with their tokens, the most first', () => {
    const entries = [row('a', '2026-12-02T00:00:00.000Z'), row('b', '2026-12-02T00:00:00.000Z'), row('c', '2026-12-02T00:00:00.000Z')];
    expect(oversizedJobs(entries, facts)).toEqual([{ jobId: 'a', title: 'Paint the shed', repo: 'octo/shed', kind: 'code', tokens: 2000 }]);
    expect(oversizedJobs(entries, facts, { sizes: ['small'], maxTokens: 1000 })).toEqual([]);
    expect(oversizedJobs(entries, facts, { sizes: ['small', 'large'], maxTokens: 0 }).map((o) => o.jobId)).toEqual(['a', 'b']);
  });

  it('flags a sharp drop of the cache read ratio over enough tokens', () => {
    const r = financialRange('month', NOW)!;
    const big = (at: string, cacheRead: number) => row('a', at, { input: 1_000_000, output: 0, cacheRead });
    const rows = financialRows([big('2026-12-02T00:00:00.000Z', 100_000)], [big('2026-11-02T00:00:00.000Z', 3_000_000)], 'repo', facts, r, NOW);
    expect(cacheShifts(rows)).toEqual([{ key: 'octo/shed', cacheReadRatio: 100_000 / 1_100_000, previousCacheReadRatio: 0.75, why: 'The cache answered 9% of the input, against 75% in the period before.' }]);
    const small = financialRows([row('a', '2026-12-02T00:00:00.000Z')], [row('a', '2026-11-02T00:00:00.000Z', { cacheRead: 9000 })], 'repo', facts, r, NOW);
    expect(cacheShifts(small)).toEqual([]);
  });

  it('exports rows as CSV with no cost column, a key a spreadsheet would run quoted as text', () => {
    const r = financialRange('month', NOW)!;
    const rows = financialRows([row('a', '2026-12-02T00:00:00.000Z', { model: '=cmd' })], [], 'model', facts, r, NOW);
    const csv = financialCsv(rows).split('\n');
    expect(csv[0]).toBe('key,jobs,tokens,input,output,cacheRead,cacheWrite,share,previousTokens,change,forecastTokens,cacheReadRatio');
    expect(csv[1]).toMatch(/^'=cmd,1,2000,1000,1000,0,0,1,0,,[\d.]+,0$/);
  });

  it('groups by user, project, tag and harness (part 5)', () => {
    const r = financialRange('month', NOW)!;
    const attributed: Record<string, FinancialJobFacts> = {
      a: { repo: 'octo/shed', user: 'ada', project: 'garden', tag: 'web', harness: 'claude-code' },
      b: { repo: 'octo/barn', user: 'bo', project: 'farm', harness: 'codex' },
    };
    const of = (id: string): FinancialJobFacts | undefined => attributed[id];
    const current = [row('a', '2026-12-02T00:00:00.000Z'), row('b', '2026-12-03T00:00:00.000Z', { output: 3000 }), row('z', '2026-12-03T00:00:00.000Z')];
    const keys = (by: Parameters<typeof financialRows>[2]) => financialRows(current, [], by, of, r, NOW).map((x) => x.key).sort();
    expect(keys('user')).toEqual(['(unattributed)', 'ada', 'bo']);
    expect(keys('project')).toEqual(['(unattributed)', 'farm', 'garden']);
    expect(keys('tag')).toEqual(['(unattributed)', 'web']);
    expect(keys('harness')).toEqual(['(none)', 'claude-code', 'codex']);
  });
});
