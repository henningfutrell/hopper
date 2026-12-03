// The financials' subscription value (issue #3022 part 6): each subscription seat's month — its list-price equivalent against
// its seat fee, at the month's pace —, idle and heavy seats by the settings' thresholds, a seat with a fee and no spend as
// idle; and each usage-based or api-key account's billed cost. Pure.
import { describe, expect, it } from 'vitest';
import { financialsValue, financialsValueMonths } from '../../src/domain/financials-value.ts';
import type { AccountMonthValue, UsageValue } from '../../src/domain/usage-value.ts';

const NOW = new Date('2026-12-11T12:00:00.000Z');
const seat = (account: string, month: string, equivalentUsd: number, o: Partial<AccountMonthValue> = {}): AccountMonthValue => ({
  account, month, mode: 'subscription', equivalentUsd, billedUsd: 0, costKnown: true, unpricedTokens: 0, tokens: 1000, jobs: 1, mergedPullRequests: 0, ...o,
});
const THRESHOLDS = { idleValue: 0.5, heavyValue: 2 };

describe('the financials subscription value (issue #3022 part 6)', () => {
  it('names the months a range touches, at most twelve, the newest last', () => {
    expect(financialsValueMonths({ from: '2026-12-01T00:00:00.000Z', to: '2027-01-01T00:00:00.000Z' })).toEqual(['2026-12']);
    expect(financialsValueMonths({ from: '2026-11-28T00:00:00.000Z', to: '2026-12-05T00:00:00.000Z' })).toEqual(['2026-11', '2026-12']);
    expect(financialsValueMonths({ from: '2025-01-01T00:00:00.000Z', to: '2026-12-11T00:00:00.000Z' })).toHaveLength(12);
    expect(financialsValueMonths({ from: '2025-01-01T00:00:00.000Z', to: '2026-12-11T00:00:00.000Z' }).at(-1)).toBe('2026-12');
  });

  it('holds each seat against its fee at the month\'s pace, and marks idle and heavy seats', () => {
    const v: UsageValue = {
      months: ['2026-11', '2026-12'],
      accounts: [
        seat('busy@example.com', '2026-11', 450, { seatFeeUsd: 200, seatValue: 2.25 }),
        // 11 of 31 days gone: $100 against a $200 fee is a pace of 100 / (200 × 11/31) ≈ 1.41.
        seat('busy@example.com', '2026-12', 100, { seatFeeUsd: 200, seatValue: 0.5 }),
        seat('quiet@example.com', '2026-12', 10, { seatFeeUsd: 100, seatValue: 0.1 }),
        seat('nofee@example.com', '2026-12', 30),
        { ...seat('api@example.com', '2026-12', 60), mode: 'api-key', billedUsd: 60 },
        { ...seat('(none)', '2026-12', 5), mode: 'subscription' },
      ],
      modes: [],
    };
    const billing = [
      { account: 'busy@example.com', mode: 'subscription' as const, seatFeeUsd: 200 },
      { account: 'quiet@example.com', mode: 'subscription' as const, seatFeeUsd: 100 },
      { account: 'unused@example.com', mode: 'subscription' as const, seatFeeUsd: 100 },
      { account: 'api@example.com', mode: 'api-key' as const },
    ];
    const r = financialsValue(v, billing, THRESHOLDS, NOW);
    expect(r.months).toEqual(['2026-11', '2026-12']);
    expect(r.thresholds).toEqual(THRESHOLDS);
    const of = (account: string, month: string) => r.seats.find((s) => s.account === account && s.month === month);
    expect(of('busy@example.com', '2026-11')).toMatchObject({ seatFeeUsd: 200, seatValue: 2.25, elapsedDays: 30, days: 30, paceValue: 2.25, use: 'heavy' });
    expect(of('busy@example.com', '2026-12')).toMatchObject({ elapsedDays: 11, days: 31, paceValue: 1.41, use: 'normal' });
    expect(of('quiet@example.com', '2026-12')).toMatchObject({ paceValue: 0.28, use: 'idle' });
    // A seat with a fee and no spend in a month is idle; it did no work.
    expect(of('unused@example.com', '2026-11')).toMatchObject({ equivalentUsd: 0, tokens: 0, jobs: 0, seatFeeUsd: 100, seatValue: 0, paceValue: 0, use: 'idle' });
    expect(of('unused@example.com', '2026-12')).toMatchObject({ use: 'idle' });
    // A seat with no fee has no value and no use; work with no account is no seat.
    expect(of('nofee@example.com', '2026-12')).toEqual(expect.not.objectContaining({ use: expect.anything() }));
    expect(of('(none)', '2026-12')).toBeUndefined();
    // The newest month first; in a month, the idle seats first.
    expect(r.seats.map((s) => `${s.month} ${s.account}`)).toEqual([
      '2026-12 unused@example.com', '2026-12 quiet@example.com', '2026-12 busy@example.com', '2026-12 nofee@example.com',
      '2026-11 quiet@example.com', '2026-11 unused@example.com', '2026-11 busy@example.com',
    ]);
    expect(r.idle).toBe(2);
    expect(r.heavy).toBe(0);
    // The accounts billed by their tokens, with their billed cost.
    expect(r.billed).toEqual([{ account: 'api@example.com', month: '2026-12', mode: 'api-key', equivalentUsd: 60, billedUsd: 60, tokens: 1000, jobs: 1 }]);
  });

  it('is empty with no subscription seat and no billed account', () => {
    expect(financialsValue({ months: ['2026-12'], accounts: [], modes: [] }, [], THRESHOLDS, NOW)).toEqual({ months: ['2026-12'], thresholds: THRESHOLDS, seats: [], billed: [], idle: 0, heavy: 0 });
  });
});
