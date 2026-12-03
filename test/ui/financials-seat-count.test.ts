// The Dashboard's seat count (issue #3022 part 14): the newest month's subscription seats with a fee, how many are idle and
// how many heavy, in words; nothing when that month has no such seat. Pure.
import { describe, expect, it } from 'vitest';
import type { FinancialsValue, SeatMonthValue } from '../../src/domain/financials-value.ts';
import { seatCountText } from '../../ui/src/model/financials-value.ts';

const seat = (o: Partial<SeatMonthValue>): SeatMonthValue => ({ account: 'a@example.com', month: '2026-12', equivalentUsd: 0, tokens: 0, jobs: 0, elapsedDays: 2, days: 31, seatFeeUsd: 100, seatValue: 0, paceValue: 0, use: 'idle', ...o });
const value = (o: Partial<FinancialsValue>): FinancialsValue => ({ months: ['2026-12'], thresholds: { idleValue: 0.5, heavyValue: 2 }, seats: [], billed: [], idle: 0, heavy: 0, ...o });

describe('the seat count (part 14)', () => {
  it('counts the newest month\'s seats with a fee, idle and heavy', () => {
    expect(seatCountText(value({ seats: [seat({}), seat({ account: 'b@example.com', use: 'heavy' })], idle: 1, heavy: 1 }))).toBe('Subscription seats in 2026-12: 2 · 1 idle · 1 heavy');
    expect(seatCountText(value({ seats: [seat({ use: 'normal' })] }))).toBe('Subscription seats in 2026-12: 1 · none idle');
  });

  it('says nothing with no seat of a fee in the newest month', () => {
    expect(seatCountText(value({ months: ['2026-11', '2026-12'], seats: [seat({ month: '2026-11' })] }))).toBeUndefined();
    const { seatFeeUsd: _fee, use: _use, ...noFee } = seat({});
    expect(seatCountText(value({ seats: [noFee] }))).toBeUndefined();
    expect(seatCountText(undefined)).toBeUndefined();
  });
});
