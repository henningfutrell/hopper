// The usage stats' fold (issue #3076): the store's sums of each group become rows with the metrics asked for, their cost by
// the price book split into billed and subscription; the range and CSV. Pure.
import { describe, expect, it } from 'vitest';
import { pricingOf } from '../../src/domain/price-book.ts';
import { bucketsOf, ndjson, usagePullCsv, usageRangeOf, usageStats, usageStatsCsv, type UsagePriceSums, type UsageStatsSums } from '../../src/domain/usage-stats.ts';

const sums = (model: string | null, more: Partial<UsageStatsSums> = {}): UsageStatsSums => ({
  bucket: '2026-12-01T00:00:00Z', keys: { model }, calls: 2, jobs: 1, turns: 1, input: 100, output: 10, cacheRead: 0, cacheWrite: 0, reasoning: 0, errors: 0, retried: 0, retries: 0, timed: 0, ...more,
});
const price = (account: string | undefined, more: Partial<UsagePriceSums> = {}): UsagePriceSums => ({
  bucket: '2026-12-01T00:00:00Z', keys: { model: 'claude-opus-5-5' }, model: 'claude-opus-5-5', day: '2026-12-01', ...(account ? { account } : {}), calls: 1,
  input: 1_000_000, output: 0, cacheRead: 0, cacheWrite: 0, cacheWrite1h: 0, reasoning: 0, ...more,
});

describe('usage stats', () => {
  it('prices each group, billed apart from subscription, and counts the calls with no price', () => {
    const pricing = pricingOf({ prices: [], accounts: [{ account: 'api@team', mode: 'api-key' }] });
    const rows = usageStats([sums('claude-opus-5-5')], [price('me@home'), price('api@team'), price(undefined, { model: 'no-such-model', calls: 3 })], { groupBy: ['model'], metrics: ['cost'], pricing });
    expect(rows).toEqual([{ bucket: '2026-12-01T00:00:00Z', group: { model: 'claude-opus-5-5' }, cost: { equivalentUsd: 8, billedUsd: 4, subscriptionUsd: 4, unpricedCalls: 3 } }]);
  });

  it('names a group with no value, leaves out a rate of nothing, and sorts by bucket then group', () => {
    const rows = usageStats([sums('b'), sums(null, { bucket: '2026-11-30T00:00:00Z', input: 0, output: 0 })], [], { groupBy: ['model'], metrics: ['cache', 'errors'], pricing: pricingOf() });
    expect(rows.map((r) => [r.bucket, r.group.model, r.cache])).toEqual([['2026-11-30T00:00:00Z', '(none)', {}], ['2026-12-01T00:00:00Z', 'b', { cacheHitRate: 0, cacheWriteShare: 0 }]]);
    expect(rows[1]!.errors).toEqual({ errors: 0, errorRate: 0, retriedCalls: 0, retryRate: 0, retries: 0 });
  });

  it('reads a named range back from now, and counts the buckets', () => {
    const now = new Date('2026-12-02T12:00:00.000Z');
    expect(usageRangeOf({}, now, 'week')).toEqual({ from: '2026-11-25T12:00:00.000Z', to: '2026-12-02T12:00:00.000Z' });
    expect(usageRangeOf({ range: 'hour' }, now, 'week')).toEqual({ from: '2026-12-02T11:00:00.000Z', to: '2026-12-02T12:00:00.000Z' });
    expect(usageRangeOf({ from: '2026-12-01T00:00:00.000Z' }, now, 'week').to).toBe('2026-12-02T12:00:00.000Z');
    expect(bucketsOf({ from: '2026-12-01T00:00:00.000Z', to: '2026-12-02T00:00:00.000Z' }, 'minute')).toBe(1440);
  });

  it('writes CSV with the metrics asked for, quoting what needs it, and NDJSON', () => {
    const rows = usageStats([sums('a,b')], [], { groupBy: ['model'], metrics: ['requests'], pricing: pricingOf() });
    expect(usageStatsCsv({ groupBy: ['model'], metrics: ['requests'], rows })).toBe('bucket,model,calls,turns,jobs\n2026-12-01T00:00:00Z,"a,b",2,1,1\n');
    expect(usagePullCsv([]).split(',')[0]).toBe('seq');
    expect(ndjson([{ a: 1 }, { b: 2 }])).toBe('{"a":1}\n{"b":2}\n');
  });
});
