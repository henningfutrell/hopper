// The value metrics on Usage (issue #3021 part 4, design.md "Value metrics"): each account's and billing mode's month in
// words. A subscription is billed its seat fee, not its tokens: its figures are list-price equivalents, and no cell or line
// calls one billed. A usage-based or api-key account's figures are billed. Pure.
import { tokenCount } from './token-ledger.ts';
import type { AccountMonthValue, BillingMode, ModeMonthValue } from './wire.ts';

const usd = (n: number): string => `$${n.toFixed(2)}`;
const MODE: Record<BillingMode, string> = { subscription: 'Subscription', 'usage-based': 'Usage-based', 'api-key': 'API key' };

/** One account's month as table cells. */
export function valueCells(r: AccountMonthValue): { equivalent: string; billed: string; seatValue: string; perMerged: string } {
  const flat = r.mode === 'subscription', per = r.perMergedPullRequest;
  return {
    equivalent: `${r.costKnown ? '' : '~'}${usd(r.equivalentUsd)}`,
    billed: flat ? (r.seatFeeUsd !== undefined ? `seat ${usd(r.seatFeeUsd)}` : 'no seat fee set') : usd(r.billedUsd),
    seatValue: r.seatValue !== undefined ? `${r.seatValue.toFixed(2)}×` : '—',
    perMerged: per ? `${flat ? `${usd(per.equivalentUsd)} equivalent` : `${usd(per.billedUsd)} billed`} · ${r.mergedPullRequests} merged` : 'none merged',
  };
}

/** One billing mode's month in one sentence. */
export function modeValueLine(m: ModeMonthValue): string {
  const flat = m.mode === 'subscription', per = m.perMergedPullRequest;
  const parts = [
    `${MODE[m.mode]}: ${flat ? `${usd(m.equivalentUsd)} list-price equivalent, not billed per token` : `${usd(m.billedUsd)} billed`}`,
    `${m.seats} seat${m.seats === 1 ? '' : 's'}${m.perSeatUsd !== undefined ? `, ${usd(m.perSeatUsd)}${flat ? ' equivalent' : ''} per seat` : ''}`,
    ...(m.seatValue !== undefined && m.seatFeesUsd !== undefined ? [`seat value ${m.seatValue.toFixed(2)}× of ${usd(m.seatFeesUsd)} in seat fees`] : []),
    per ? `${usd(flat ? per.equivalentUsd : per.billedUsd)} ${flat ? 'equivalent' : 'billed'} per merged pull request (${m.mergedPullRequests})` : 'no pull request merged',
    ...(m.unpricedTokens > 0 ? [`${tokenCount(m.unpricedTokens)} unpriced tokens not counted`] : []),
  ];
  return `${parts.join(' · ')}.`;
}
