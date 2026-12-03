// The Financials view's subscription value (issue #3022 part 6, design.md "Financials"): the words of a seat's month — its
// equivalent against its fee, its pace value and whether it is idle or heavy —, the inputs a hover shows so a person can
// check the pace value, and the line of an account billed by its tokens. Pure.
import type { BilledMonth, SeatMonthValue, SeatUse } from './wire.ts';
import { money, percent, type MoneyFormat } from './financials.ts';

export const SEAT_USE_WORDS: Record<SeatUse, string> = { idle: 'idle', normal: 'in use', heavy: 'heavy' };

/** One seat's month in a line: what it spent, against its fee and at the month's pace. */
export function seatLine(s: SeatMonthValue, d: MoneyFormat | number): string {
  if (s.seatFeeUsd === undefined) return `${money(s.equivalentUsd, d)} equivalent, no seat fee set`;
  const pace = s.elapsedDays < s.days ? `, ${percent(s.paceValue ?? 0)} at the month's pace` : '';
  return `${money(s.equivalentUsd, d)} equivalent against a ${money(s.seatFeeUsd, d)} seat fee: ${percent(s.seatValue ?? 0)} of it${pace} · ${SEAT_USE_WORDS[s.use ?? 'normal']}`;
}

/** The inputs of a seat's pace value, for a hover. */
export function seatTitle(s: SeatMonthValue, d: MoneyFormat | number, t: { idleValue: number; heavyValue: number }): string {
  const base = `${s.jobs} job${s.jobs === 1 ? '' : 's'}, ${s.tokens.toLocaleString('en-US')} tokens.`;
  if (s.seatFeeUsd === undefined) return `${base} Set a seat fee in Settings, Prices and billing to see its value.`;
  const paced = s.seatFeeUsd * (s.elapsedDays / s.days);
  return `${base} Pace value: ${money(s.equivalentUsd, d)} equivalent over ${money(s.seatFeeUsd, d)} × ${s.elapsedDays}/${s.days} days = ${money(paced, d)}, so ${percent(s.paceValue ?? 0)}. Idle under ${percent(t.idleValue)}, heavy from ${percent(t.heavyValue)}.`;
}

/** One month of an account billed by its tokens. */
export const billedLine = (b: BilledMonth, d: MoneyFormat | number): string =>
  `${money(b.billedUsd, d)} billed (${b.mode}) · ${money(b.equivalentUsd, d)} equivalent · ${b.jobs} job${b.jobs === 1 ? '' : 's'}`;
