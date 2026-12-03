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
  const merges = store.events.between(['job.pull_request_merged'], from).filter((e) => e.jobId !== undefined);
  // The accounts of the merging jobs, read in one batch (issue #3022 part 14), not one read a job.
  const accountsOf = new Map<string, Set<string>>();
  for (const e of store.tokenLedger.list({ jobIds: [...new Set(merges.map((m) => m.jobId!))] })) {
    if (e.account) accountsOf.set(e.jobId, (accountsOf.get(e.jobId) ?? new Set()).add(e.account));
  }
  // Each merged pull request once, its first merge; its accounts: those of every job that recorded its merge.
  const merged = new Map<string, MergedPullRequestSpend>();
  for (const e of merges) {
    const pr = (e.data as { pullRequest: string }).pullRequest, was = merged.get(pr);
    merged.set(pr, { pullRequest: pr, at: was?.at ?? e.at, accounts: [...new Set([...(was?.accounts ?? []), ...(accountsOf.get(e.jobId!) ?? [])])] });
  }
  const billing = usagePricingOf(store.settings.getUsagePricing()).accounts;
  return usageValue(store.tokenLedger.list({ since: from }), [...merged.values()], pricingOfStore(store), billing, months);
}
