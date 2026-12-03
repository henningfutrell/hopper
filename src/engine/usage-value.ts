// The value metrics of a user's store (issue #3021 part 4, design.md "Value metrics"): each account's and each billing mode's
// spend per month, against the seat fee, per seat and per merged pull request. Read by `GET /api/usage/value`
// (src/http/usage-value.ts) and the financials' subscription value (issue #3022 part 6, ./financials.ts). Read only.
import type { UserStore } from '../domain/ports.ts';
import { usagePricingOf } from '../domain/price-book.ts';
import { usageValue, type MergedPullRequestSpend, type UsageValue } from '../domain/usage-value.ts';
import { pricingOfStore } from './usage-pricing.ts';

/** The value metrics of a user's store over `months` (`YYYY-MM`, oldest first); also the Financials view's subscription value (issue #3022 part 6). */
export function usageValueOfMonths(store: UserStore, months: readonly string[]): UsageValue {
  const from = `${months[0]}-01T00:00:00.000Z`;
  const accountsOf = new Map<string, string[]>();
  const jobAccounts = (jobId: string): string[] => {
    if (!accountsOf.has(jobId)) accountsOf.set(jobId, [...new Set(store.tokenLedger.list({ jobId }).flatMap((e) => (e.account ? [e.account] : [])))]);
    return accountsOf.get(jobId)!;
  };
  // Each merged pull request once, its first merge; its accounts: those of every job that recorded its merge.
  const merged = new Map<string, MergedPullRequestSpend>();
  for (const e of store.events.between(['job.pull_request_merged'], from)) {
    if (!e.jobId) continue;
    const pr = (e.data as { pullRequest: string }).pullRequest, was = merged.get(pr);
    merged.set(pr, { pullRequest: pr, at: was?.at ?? e.at, accounts: [...new Set([...(was?.accounts ?? []), ...jobAccounts(e.jobId)])] });
  }
  const billing = usagePricingOf(store.settings.getUsagePricing()).accounts;
  return usageValue(store.tokenLedger.list({ since: from }), [...merged.values()], pricingOfStore(store), billing, months);
}
