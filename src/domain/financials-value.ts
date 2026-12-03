// The financials' subscription value (issue #3022 part 6, design.md "Financials"): from the value metrics (issue #3021,
// usage-value.ts), each subscription seat's month in the months the range touches — its list-price equivalent against its
// seat fee, and the **pace value**: the equivalent over the fee's share of the days gone, so a month that is not over yet
// is judged by its pace. A seat whose pace value is under the settings' `idleValue` is **idle**, at `heavyValue` or more
// **heavy**. A seat with a fee and no spend in a month is idle that month. Each account whose billing mode bills its tokens
// (`usage-based`, `api-key`) with its billed cost. Pure.
import type { AccountBilling, BillingMode } from './price-book.ts';
import { NO_ACCOUNT, type UsageValue } from './usage-value.ts';

/** The pace values that make a seat idle (under `idleValue`) or heavy (`heavyValue` or more). */
export interface SeatThresholds { idleValue: number; heavyValue: number }

export type SeatUse = 'idle' | 'normal' | 'heavy';

/**
 * One subscription seat's month. `elapsedDays` of `days`: the days gone (all of a past month). With a fee: `seatValue`, the
 * equivalent over the fee; `paceValue`, the equivalent over the fee times `elapsedDays / days`; `use` by the thresholds.
 */
export interface SeatMonthValue {
  account: string; month: string; equivalentUsd: number; tokens: number; jobs: number; elapsedDays: number; days: number;
  seatFeeUsd?: number; seatValue?: number; paceValue?: number; use?: SeatUse;
}

/** One month of an account billed by its tokens. */
export interface BilledMonth { account: string; month: string; mode: BillingMode; equivalentUsd: number; billedUsd: number; tokens: number; jobs: number }

/** The view's `value`. `idle` and `heavy`: the seats of the newest month that are so. */
export interface FinancialsValue { months: string[]; thresholds: SeatThresholds; seats: SeatMonthValue[]; billed: BilledMonth[]; idle: number; heavy: number }

/** At most so many months. */
export const VALUE_MONTHS = 12;

const DAY_MS = 86_400_000;
const ratio = (n: number): number => Math.round(n * 100) / 100;
const USE_ORDER: Record<SeatUse | 'none', number> = { idle: 0, normal: 1, heavy: 2, none: 3 };

/** The UTC calendar months a range (`to` exclusive) touches, the newest last, at most VALUE_MONTHS. */
export function financialsValueMonths(range: { from: string; to: string }): string[] {
  const last = new Date(Date.parse(range.to) - 1), first = new Date(range.from);
  const n = Math.min(VALUE_MONTHS, (last.getUTCFullYear() - first.getUTCFullYear()) * 12 + last.getUTCMonth() - first.getUTCMonth() + 1);
  return Array.from({ length: Math.max(1, n) }, (_, i) => new Date(Date.UTC(last.getUTCFullYear(), last.getUTCMonth() - (n - 1 - i), 1)).toISOString().slice(0, 7));
}

/** The days of `month` and how many of them are gone at `now` (all of a past month, none of a month to come). */
function daysOf(month: string, now: Date): { elapsedDays: number; days: number } {
  const start = Date.parse(`${month}-01T00:00:00.000Z`), [y, m] = month.split('-').map(Number) as [number, number];
  const days = new Date(Date.UTC(y, m, 0)).getUTCDate();
  return { days, elapsedDays: Math.min(days, Math.max(0, Math.ceil((now.getTime() - start) / DAY_MS))) };
}

/** The subscription value of `v` (value metrics over the range's months); `billing`: the accounts' settings, for the seats with a fee and no spend. */
export function financialsValue(v: UsageValue, billing: readonly AccountBilling[], thresholds: SeatThresholds, now: Date): FinancialsValue {
  const fees = new Map(billing.flatMap((b) => (b.mode === 'subscription' && b.seatFeeUsd !== undefined && b.seatFeeUsd > 0 ? [[b.account, b.seatFeeUsd] as const] : [])));
  const seat = (account: string, month: string, equivalentUsd: number, tokens: number, jobs: number, fee: number | undefined): SeatMonthValue => {
    const d = daysOf(month, now);
    if (fee === undefined) return { account, month, equivalentUsd, tokens, jobs, ...d };
    const paced = fee * (d.elapsedDays / d.days), paceValue = paced > 0 ? ratio(equivalentUsd / paced) : 0;
    const use: SeatUse = paceValue < thresholds.idleValue ? 'idle' : paceValue >= thresholds.heavyValue ? 'heavy' : 'normal';
    return { account, month, equivalentUsd, tokens, jobs, ...d, seatFeeUsd: fee, seatValue: ratio(equivalentUsd / fee), paceValue, use };
  };
  const seats: SeatMonthValue[] = [], billed: BilledMonth[] = [];
  for (const a of v.accounts) {
    if (a.account === NO_ACCOUNT) continue;
    if (a.mode === 'subscription') seats.push(seat(a.account, a.month, a.equivalentUsd, a.tokens, a.jobs, a.seatFeeUsd ?? fees.get(a.account)));
    else billed.push({ account: a.account, month: a.month, mode: a.mode, equivalentUsd: a.equivalentUsd, billedUsd: a.billedUsd, tokens: a.tokens, jobs: a.jobs });
  }
  // A seat with a fee that spent nothing in a month: idle that month.
  for (const month of v.months) for (const [account, fee] of fees) {
    if (!seats.some((s) => s.account === account && s.month === month)) seats.push(seat(account, month, 0, 0, 0, fee));
  }
  seats.sort((a, b) => b.month.localeCompare(a.month) || USE_ORDER[a.use ?? 'none'] - USE_ORDER[b.use ?? 'none'] || (a.paceValue ?? 0) - (b.paceValue ?? 0) || a.account.localeCompare(b.account));
  billed.sort((a, b) => b.month.localeCompare(a.month) || b.billedUsd - a.billedUsd || a.account.localeCompare(b.account));
  const newest = v.months.at(-1), inNewest = seats.filter((s) => s.month === newest);
  return { months: [...v.months], thresholds, seats, billed, idle: inNewest.filter((s) => s.use === 'idle').length, heavy: inNewest.filter((s) => s.use === 'heavy').length };
}
