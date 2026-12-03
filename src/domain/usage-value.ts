// Value metrics (issue #3021 part 4, design.md "Value metrics"): what each account and each billing mode spent in each UTC
// calendar month — the list-price equivalent always, the billed cost where its mode bills tokens —, held against the seat's
// fee (the **seat value**: the equivalent over the fee), per seat, and per pull request merged that month. A month counts a
// ledger row on the day of its session's last counted message, and a merged pull request on the day of its merge, as the
// ledger's `perMerged` does. A pull request counts on each account its jobs spent on. Pure.
import { type AccountBilling, type BillingMode, type Pricing } from './price-book.ts';
import { sumTokenUse, type TokenLedgerEntry } from './token-usage.ts';

/** A pull request merged at `at`, and the accounts its jobs spent tokens on (any time). */
export interface MergedPullRequestSpend { pullRequest: string; at: string; accounts: readonly string[] }

/** Spend of one account or mode in one month. `tokens`: every token; `jobs`: the jobs that spent them. */
export interface MonthSpend { equivalentUsd: number; billedUsd: number; costKnown: boolean; unpricedTokens: number; tokens: number; jobs: number }

/** The month's spend over the pull requests merged that month. */
export interface PerMergedCost { equivalentUsd: number; billedUsd: number }

/** One account's month. `seatFeeUsd`: the configured fee; `seatValue`: the equivalent over it. */
export interface AccountMonthValue extends MonthSpend {
  account: string; month: string; mode: BillingMode;
  seatFeeUsd?: number; seatValue?: number;
  mergedPullRequests: number; perMergedPullRequest?: PerMergedCost;
}

/**
 * One billing mode's month. `seats`: its accounts that spent; `perSeatUsd`: their equivalent over them (work with no account
 * counts in the mode, but is no seat). `seatFeesUsd`: the fees of its seats that have one; `seatValue`: those seats' equivalent over it.
 */
export interface ModeMonthValue extends MonthSpend {
  mode: BillingMode; month: string; seats: number; perSeatUsd?: number;
  seatFeesUsd?: number; seatValue?: number;
  mergedPullRequests: number; perMergedPullRequest?: PerMergedCost;
}

/** `GET /api/usage/value`: the months, oldest first; each account's and each mode's, by month then key. */
export interface UsageValue { months: string[]; accounts: AccountMonthValue[]; modes: ModeMonthValue[] }

/** The key of the rows that name no account. */
export const NO_ACCOUNT = '(none)';

const cents = (usd: number): number => Math.round(usd * 100) / 100;
const ratio = (n: number): number => Math.round(n * 100) / 100;
const monthOf = (at: string): string => at.slice(0, 7);

/** The last `n` UTC calendar months up to the one of `now`, oldest first (`YYYY-MM`). */
export function usageValueMonths(now: Date, n: number): string[] {
  const y = now.getUTCFullYear(), m = now.getUTCMonth();
  return Array.from({ length: n }, (_, i) => new Date(Date.UTC(y, m - (n - 1 - i), 1)).toISOString().slice(0, 7));
}

function spendOf(rows: readonly TokenLedgerEntry[], pricing: Pricing): MonthSpend {
  const t = sumTokenUse(rows, pricing);
  return {
    equivalentUsd: cents(t.cost.equivalentUsd), billedUsd: cents(t.cost.billedUsd), costKnown: t.cost.costKnown, unpricedTokens: t.cost.unpricedTokens,
    tokens: t.input + t.output + t.cacheRead + t.cacheWrite, jobs: new Set(rows.map((r) => r.jobId)).size,
  };
}

const perMerged = (s: MonthSpend, merged: number): { mergedPullRequests: number; perMergedPullRequest?: PerMergedCost } =>
  merged > 0 ? { mergedPullRequests: merged, perMergedPullRequest: { equivalentUsd: cents(s.equivalentUsd / merged), billedUsd: cents(s.billedUsd / merged) } } : { mergedPullRequests: 0 };

/** The value metrics of `entries` and `merged` over `months`; `billing`: each account's setting, for its seat fee. */
export function usageValue(entries: readonly TokenLedgerEntry[], merged: readonly MergedPullRequestSpend[], pricing: Pricing, billing: readonly AccountBilling[], months: readonly string[]): UsageValue {
  const within = new Set(months);
  const fees = new Map(billing.flatMap((b) => (b.seatFeeUsd !== undefined && b.seatFeeUsd > 0 ? [[b.account, b.seatFeeUsd] as const] : [])));
  const modeOf = (account: string): BillingMode => pricing.modeOf(account === NO_ACCOUNT ? undefined : account);
  const byAccount = new Map<string, TokenLedgerEntry[]>();
  for (const e of entries) {
    const month = monthOf(e.last ?? e.readAt);
    if (!within.has(month)) continue;
    const key = `${month} ${e.account ?? NO_ACCOUNT}`;
    byAccount.set(key, [...(byAccount.get(key) ?? []), e]);
  }
  const mergedIn = (month: string, on: (account: string) => boolean): number =>
    merged.filter((m) => monthOf(m.at) === month && m.accounts.some(on)).length;

  const accounts = [...byAccount].map(([key, rows]): AccountMonthValue => {
    const month = key.slice(0, 7), account = key.slice(8), mode = modeOf(account), s = spendOf(rows, pricing), fee = fees.get(account);
    return { account, month, mode, ...s, ...(fee !== undefined ? { seatFeeUsd: fee, seatValue: ratio(s.equivalentUsd / fee) } : {}), ...perMerged(s, mergedIn(month, (a) => a === account)) };
  }).sort((a, b) => a.month.localeCompare(b.month) || a.account.localeCompare(b.account));

  const byMode = new Map<string, { rows: TokenLedgerEntry[]; seats: AccountMonthValue[] }>();
  for (const a of accounts) {
    const key = `${a.month} ${a.mode}`;
    const g = byMode.get(key) ?? { rows: [], seats: [] };
    g.rows.push(...byAccount.get(`${a.month} ${a.account}`)!);
    if (a.account !== NO_ACCOUNT) g.seats.push(a);
    byMode.set(key, g);
  }
  const modes = [...byMode].map(([key, g]): ModeMonthValue => {
    const month = key.slice(0, 7), mode = key.slice(8) as BillingMode, s = spendOf(g.rows, pricing);
    const seated = g.seats.reduce((sum, a) => sum + a.equivalentUsd, 0);
    const feed = g.seats.filter((a) => a.seatFeeUsd !== undefined);
    const feesUsd = feed.reduce((sum, a) => sum + a.seatFeeUsd!, 0), feedUsd = feed.reduce((sum, a) => sum + a.equivalentUsd, 0);
    return {
      mode, month, ...s, seats: g.seats.length, ...(g.seats.length > 0 ? { perSeatUsd: cents(seated / g.seats.length) } : {}),
      ...(feesUsd > 0 ? { seatFeesUsd: cents(feesUsd), seatValue: ratio(feedUsd / feesUsd) } : {}),
      ...perMerged(s, mergedIn(month, (a) => modeOf(a) === mode)),
    };
  }).sort((a, b) => a.month.localeCompare(b.month) || a.mode.localeCompare(b.mode));

  return { months: [...months], accounts, modes };
}
