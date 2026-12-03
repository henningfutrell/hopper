// The financials (issue #3022): the token ledger read as money, pure. Ranges, rows against the period before, the
// run-rate forecast, the unit cost of a merged pull request with its spread, the oversized jobs, cache shifts, the CSV.
import { describe, expect, it } from 'vitest';
import { cacheShifts, financialCsv, financialRange, financialRows, oversizedJobs, runRate, spreadOf, unitCosts, type FinancialJobFacts } from '../../src/domain/financials.ts';
import { estimatedCostUsd, type TokenLedgerEntry } from '../../src/domain/token-usage.ts';
import { pricingOf } from '../../src/domain/price-book.ts';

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
const opus = (input: number, output: number): number => estimatedCostUsd('claude-opus-5-5', { input, output, cacheRead: 0, cacheWrite: 0 })!;

describe('the financials (issue #3022)', () => {
  it('names a range and the period before it', () => {
    expect(financialRange('month', NOW)).toEqual({ range: 'month', from: '2026-12-01T00:00:00.000Z', to: '2027-01-01T00:00:00.000Z', days: 31, previous: { from: '2026-11-01T00:00:00.000Z', to: '2026-12-01T00:00:00.000Z', days: 30 } });
    expect(financialRange('day', NOW)).toMatchObject({ from: '2026-12-11T00:00:00.000Z', to: '2026-12-12T00:00:00.000Z', days: 1, previous: { from: '2026-12-10T00:00:00.000Z' } });
    expect(financialRange('week', NOW)).toMatchObject({ from: '2026-12-05T00:00:00.000Z', to: '2026-12-12T00:00:00.000Z', days: 7, previous: { from: '2026-11-28T00:00:00.000Z', days: 7 } });
    expect(financialRange('custom', NOW, { from: '2026-11-01', to: '2026-11-10' })).toMatchObject({ from: '2026-11-01T00:00:00.000Z', to: '2026-11-11T00:00:00.000Z', days: 10, previous: { from: '2026-10-22T00:00:00.000Z', days: 10 } });
    expect(financialRange('custom', NOW, { from: '2026-11-10', to: '2026-11-01' })).toBeUndefined();
    expect(financialRange('custom', NOW)).toBeUndefined();
  });

  it('sums the rows per group against the same group before, with shares that sum to the whole', () => {
    const r = financialRange('month', NOW)!;
    const current = [row('a', '2026-12-02T00:00:00.000Z'), row('b', '2026-12-03T00:00:00.000Z', { output: 3000 }), row('c', '2026-12-04T00:00:00.000Z')];
    const previous = [row('a', '2026-11-20T00:00:00.000Z')];
    const rows = financialRows(current, previous, 'repo', facts, r, NOW);
    expect(rows.map((x) => [x.key, x.jobs])).toEqual([['octo/barn', 1], ['octo/shed', 2]]);
    expect(rows.reduce((s, x) => s + x.share, 0)).toBeCloseTo(1, 9);
    const shed = rows[1]!;
    expect(shed.costUsd).toBeCloseTo(2 * opus(1000, 1000), 12);
    expect(shed.previousCostUsd).toBeCloseTo(opus(1000, 1000), 12);
    expect(shed.change).toBeCloseTo(1, 9);
    expect(rows[0]!.change).toBeUndefined();
    expect(shed.tokens).toBe(4000);
    // Ten and a half days of thirty-one: the forecast is the run rate, with its inputs.
    expect(shed.forecast).toMatchObject({ method: 'run_rate', elapsedDays: 10.5, days: 31 });
    expect(shed.forecast!.forecastUsd).toBeCloseTo((shed.costUsd / 10.5) * 31, 9);
    expect(financialRows(current, [], 'day', facts, r, NOW)[0]!.forecast).toBeUndefined();
    expect(financialRows(current, [], 'tier', facts, r, NOW).map((x) => x.key)).toEqual(['strong', 'cheap']);
    expect(financialRows([row('z', '2026-12-02T00:00:00.000Z')], [], 'kind', facts, r, NOW)[0]!.key).toBe('(none)');
  });

  it('forecasts a range that has passed as what it spent', () => {
    const r = financialRange('custom', NOW, { from: '2026-11-01', to: '2026-11-30' })!;
    expect(runRate(12, r, NOW)).toEqual({ method: 'run_rate', spentUsd: 12, elapsedDays: 30, days: 30, forecastUsd: 12 });
  });

  it('spreads the cost of merged pull requests: mean, median and worst decile, per group', () => {
    expect(spreadOf([])).toBeUndefined();
    expect(spreadOf([4, 1, 3, 2])).toEqual({ count: 4, meanUsd: 2.5, medianUsd: 2.5, worstDecileUsd: 4 });
    expect(spreadOf([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 100])).toMatchObject({ medianUsd: 6, worstDecileUsd: 10 });
    const merged = [
      { pullRequest: 'pr/1', entries: [row('a', '2026-12-02T00:00:00.000Z'), row('c', '2026-12-02T00:00:00.000Z')] },
      { pullRequest: 'pr/2', entries: [row('b', '2026-12-03T00:00:00.000Z')] },
    ];
    const [all] = unitCosts(merged, facts);
    expect(all).toMatchObject({ key: 'all', count: 2, meanTokens: 3000 });
    expect(all!.meanUsd).toBeCloseTo(1.5 * opus(1000, 1000), 12);
    expect(unitCosts(merged, facts, 'kind').map((u) => [u.key, u.count])).toEqual([['code', 1], ['research', 1], ['tend', 1]]);
  });

  it('lists the small jobs on the strong tier, with what the cheap tier would have cost', () => {
    const entries = [row('a', '2026-12-02T00:00:00.000Z'), row('b', '2026-12-02T00:00:00.000Z'), row('c', '2026-12-02T00:00:00.000Z')];
    const [job, ...rest] = oversizedJobs(entries, facts, 'sonnet');
    expect(rest).toEqual([]);
    const cheap = estimatedCostUsd('claude-sonnet-5-5', { input: 1000, output: 1000, cacheRead: 0, cacheWrite: 0 })!;
    expect(job).toMatchObject({ jobId: 'a', title: 'Paint the shed', repo: 'octo/shed', kind: 'code', cheapModel: 'claude-sonnet-5-5' });
    expect(job!.cheapCostUsd).toBeCloseTo(cheap, 12);
    expect(job!.savingUsd).toBeCloseTo(opus(1000, 1000) - cheap, 12);
    expect(oversizedJobs(entries, facts, 'no-such-model')[0]).not.toHaveProperty('savingUsd');
  });

  it('flags a sharp drop of the cache read ratio over enough tokens', () => {
    const r = financialRange('month', NOW)!;
    const big = (at: string, cacheRead: number) => row('a', at, { input: 1_000_000, output: 0, cacheRead });
    const rows = financialRows([big('2026-12-02T00:00:00.000Z', 100_000)], [big('2026-11-02T00:00:00.000Z', 3_000_000)], 'repo', facts, r, NOW);
    expect(cacheShifts(rows)).toEqual([{ key: 'octo/shed', cacheReadRatio: 100_000 / 1_100_000, previousCacheReadRatio: 0.75, why: 'The cache answered 9% of the input, against 75% in the period before.' }]);
    const small = financialRows([row('a', '2026-12-02T00:00:00.000Z')], [row('a', '2026-11-02T00:00:00.000Z', { cacheRead: 9000 })], 'repo', facts, r, NOW);
    expect(cacheShifts(small)).toEqual([]);
  });

  it('exports rows as CSV, a key a spreadsheet would run quoted as text', () => {
    const r = financialRange('month', NOW)!;
    const rows = financialRows([row('a', '2026-12-02T00:00:00.000Z', { model: '=cmd' })], [], 'model', facts, r, NOW);
    const csv = financialCsv(rows).split('\n');
    expect(csv[0]).toBe('key,jobs,tokens,input,output,cacheRead,cacheWrite,costUsd,costKnown,equivalentUsd,billedUsd,share,previousCostUsd,change,forecastUsd,cacheReadRatio');
    expect(csv[1]).toMatch(/^'=cmd,1,2000,1000,1000,0,0,0,false,0,0,0,0,,0,0$/);
  });

  it('groups by user, project, tag, provider, harness and billing mode, and keeps the billed cost apart (part 5)', () => {
    const r = financialRange('month', NOW)!;
    const attributed: Record<string, FinancialJobFacts> = {
      a: { repo: 'octo/shed', user: 'ada', project: 'garden', tag: 'web', harness: 'claude-code' },
      b: { repo: 'octo/barn', user: 'bo', project: 'farm', harness: 'codex' },
    };
    const of = (id: string): FinancialJobFacts | undefined => attributed[id];
    const current = [row('a', '2026-12-02T00:00:00.000Z', { account: 'api@example.test' }), row('b', '2026-12-03T00:00:00.000Z', { output: 3000 }), row('z', '2026-12-03T00:00:00.000Z')];
    const pricing = pricingOf({ prices: [], accounts: [{ account: 'api@example.test', mode: 'api-key' }] });
    const keys = (by: Parameters<typeof financialRows>[2]) => financialRows(current, [], by, of, r, NOW, undefined, pricing).map((x) => x.key).sort();
    expect(keys('user')).toEqual(['(unattributed)', 'ada', 'bo']);
    expect(keys('project')).toEqual(['(unattributed)', 'farm', 'garden']);
    expect(keys('tag')).toEqual(['(unattributed)', 'web']);
    expect(keys('harness')).toEqual(['(none)', 'claude-code', 'codex']);
    expect(keys('provider')).toEqual(['anthropic']);
    expect(keys('billing_mode')).toEqual(['api-key', 'subscription']);
    // The billed cost: only the api-key account's row; the equivalent: every row.
    const modes = financialRows(current, [], 'billing_mode', of, r, NOW, undefined, pricing);
    const api = modes.find((x) => x.key === 'api-key')!, sub = modes.find((x) => x.key === 'subscription')!;
    expect(api.cost.billedUsd).toBeCloseTo(opus(1000, 1000), 12);
    expect(sub.cost.billedUsd).toBe(0);
    expect(sub.cost.equivalentUsd).toBeCloseTo(opus(1000, 3000) + opus(1000, 1000), 12);
    const line = financialCsv(modes).split('\n').find((l) => l.startsWith('api-key,'))!;
    expect(line.split(',').slice(9, 11).map(Number)).toEqual([api.cost.equivalentUsd, api.cost.billedUsd]);
  });
});
