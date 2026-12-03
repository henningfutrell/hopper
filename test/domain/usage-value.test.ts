// Value metrics (issue #3021 part 4): each account's and each billing mode's spend per calendar month, at list price and as
// billed, against the seat's fee, per seat, and per merged pull request.
import { describe, expect, it } from 'vitest';
import { pricingOf } from '../../src/domain/price-book.ts';
import type { TokenLedgerEntry } from '../../src/domain/token-usage.ts';
import { usageValue, usageValueMonths } from '../../src/domain/usage-value.ts';

const row = (jobId: string, account: string | undefined, last: string, model = 'claude-opus-5-5', input = 1_000_000): TokenLedgerEntry =>
  ({ jobId, session: `s-${jobId}-${account}-${last}`, readAt: last, last, ...(account ? { account } : {}), model, turns: 1, input, output: 0, cacheRead: 0, cacheWrite: 0 });

describe('usageValueMonths', () => {
  it('answers the calendar months up to this one, oldest first', () => {
    expect(usageValueMonths(new Date('2026-01-15T10:00:00.000Z'), 3)).toEqual(['2025-11', '2025-12', '2026-01']);
    expect(usageValueMonths(new Date('2026-12-02T10:00:00.000Z'), 1)).toEqual(['2026-12']);
  });
});

describe('usageValue', () => {
  const settings = { prices: [], accounts: [{ account: 'max@example.com', mode: 'subscription' as const, seatFeeUsd: 200 }, { account: 'key@example.com', mode: 'api-key' as const }] };
  const pricing = pricingOf(settings, new Set(['ent@example.com']));

  it('gives each account its month: both costs, the seat fee, the seat value and the cost per merged pull request', () => {
    const entries = [
      row('j1', 'max@example.com', '2026-11-03T10:00:00.000Z'), row('j2', 'max@example.com', '2026-11-04T10:00:00.000Z'),
      row('j3', 'key@example.com', '2026-11-05T10:00:00.000Z'), row('j4', 'ent@example.com', '2026-12-01T10:00:00.000Z'),
    ];
    const merged = [
      { pullRequest: 'pr/1', at: '2026-11-10T10:00:00.000Z', accounts: ['max@example.com'] },
      { pullRequest: 'pr/2', at: '2026-11-11T10:00:00.000Z', accounts: ['max@example.com', 'key@example.com'] },
      { pullRequest: 'pr/3', at: '2026-10-11T10:00:00.000Z', accounts: ['max@example.com'] },
    ];
    const v = usageValue(entries, merged, pricing, settings.accounts, ['2026-11', '2026-12']);
    expect(v.months).toEqual(['2026-11', '2026-12']);
    expect(v.accounts).toEqual([
      { account: 'key@example.com', month: '2026-11', mode: 'api-key', equivalentUsd: 4, billedUsd: 4, costKnown: true, unpricedTokens: 0, tokens: 1_000_000, jobs: 1, mergedPullRequests: 1, perMergedPullRequest: { equivalentUsd: 4, billedUsd: 4 } },
      { account: 'max@example.com', month: '2026-11', mode: 'subscription', equivalentUsd: 8, billedUsd: 0, costKnown: true, unpricedTokens: 0, tokens: 2_000_000, jobs: 2, seatFeeUsd: 200, seatValue: 0.04, mergedPullRequests: 2, perMergedPullRequest: { equivalentUsd: 4, billedUsd: 0 } },
      { account: 'ent@example.com', month: '2026-12', mode: 'usage-based', equivalentUsd: 4, billedUsd: 4, costKnown: true, unpricedTokens: 0, tokens: 1_000_000, jobs: 1, mergedPullRequests: 0 },
    ]);
  });

  it('sums each billing mode per month: its seats, the spend per seat, and its cost per merged pull request', () => {
    const entries = [
      row('j1', 'max@example.com', '2026-11-03T10:00:00.000Z'), row('j2', 'pro@example.com', '2026-11-04T10:00:00.000Z'),
      row('j5', undefined, '2026-11-06T10:00:00.000Z'), row('j3', 'key@example.com', '2026-11-05T10:00:00.000Z'),
    ];
    const merged = [{ pullRequest: 'pr/1', at: '2026-11-10T10:00:00.000Z', accounts: ['max@example.com', 'pro@example.com'] }];
    const v = usageValue(entries, merged, pricing, settings.accounts, ['2026-11']);
    expect(v.modes).toEqual([
      { mode: 'api-key', month: '2026-11', equivalentUsd: 4, billedUsd: 4, costKnown: true, unpricedTokens: 0, tokens: 1_000_000, jobs: 1, seats: 1, perSeatUsd: 4, mergedPullRequests: 0 },
      // Work with no account counts in its mode's spend, but is no seat. Only max@ has a seat fee.
      { mode: 'subscription', month: '2026-11', equivalentUsd: 12, billedUsd: 0, costKnown: true, unpricedTokens: 0, tokens: 3_000_000, jobs: 3, seats: 2, perSeatUsd: 4, seatFeesUsd: 200, seatValue: 0.02, mergedPullRequests: 1, perMergedPullRequest: { equivalentUsd: 12, billedUsd: 0 } },
    ]);
    // The modes of a month sum to the accounts of that month.
    const sum = (xs: { equivalentUsd: number }[]) => xs.reduce((s, x) => s + x.equivalentUsd, 0);
    expect(sum(v.modes)).toBe(sum(v.accounts));
  });

  it('counts an unpriced model as unpriced tokens, not as cost, and leaves months out of the range', () => {
    const entries = [row('j1', 'max@example.com', '2026-11-03T10:00:00.000Z', 'gpt-9', 500), row('j2', 'max@example.com', '2026-09-03T10:00:00.000Z')];
    const v = usageValue(entries, [], pricing, settings.accounts, ['2026-11']);
    expect(v.accounts).toEqual([
      { account: 'max@example.com', month: '2026-11', mode: 'subscription', equivalentUsd: 0, billedUsd: 0, costKnown: false, unpricedTokens: 500, tokens: 500, jobs: 1, seatFeeUsd: 200, seatValue: 0, mergedPullRequests: 0 },
    ]);
  });
});
