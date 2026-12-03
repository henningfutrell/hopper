// Value metrics' read (issue #3021 part 4, design.md "Value metrics"): GET /api/usage/value?months=N, the request's user's
// token ledger over the last N UTC calendar months, this one so far: each account's and each billing mode's list-price
// equivalent and billed cost, its seat fee and seat value, the spend per seat, and the cost per pull request merged. Read only.
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import type { Clock } from '../domain/ports.ts';
import { usagePricingOf } from '../domain/price-book.ts';
import { usageValue, usageValueMonths, type MergedPullRequestSpend, type UsageValue } from '../domain/usage-value.ts';
import { pricingOfStore } from '../engine/usage-pricing.ts';
import { parseWith } from './errors.ts';
import type { Operation } from './openapi-operation.ts';
import type { TenantParts } from './tenants.ts';

export const USAGE_VALUE_MONTHS = 12;

export const usageValueQuery = z.object({
  months: z.coerce.number().int().min(1).max(USAGE_VALUE_MONTHS).default(3)
    .meta({ description: `how many UTC calendar months, this one so far among them (default 3, at most ${USAGE_VALUE_MONTHS})` }),
});

export const USAGE_VALUE_OPERATIONS: Operation[] = [
  { method: 'get', path: '/api/usage/value', tag: 'Machines and usage', summary: 'Value metrics: spend per account and billing mode per month, against the seat fee, per seat and per merged pull request', description: 'Issue #3021 part 4. The token ledger over `months` UTC calendar months, this one so far (`months`, oldest first). A row counts in the month of its session\'s last counted message. `accounts`: each account and month — `mode` (`GET /api/usage/pricing`), `equivalentUsd` (at list price, always), `billedUsd` (the part its mode bills: 0 on a `subscription` account, which is billed its seat fee, not its tokens), `costKnown` and `unpricedTokens` (tokens of a model with no price: no cost, never 0 as known), `tokens`, `jobs`; with a configured seat fee, `seatFeeUsd` and `seatValue` (the equivalent over the fee); `mergedPullRequests` (merged that month, whose jobs spent on the account, any time) and `perMergedPullRequest` (`equivalentUsd`, `billedUsd`: the month\'s spend over them; absent when none was merged). Work with no account is the account `(none)`. `modes`: each billing mode and month, summed — the same fields, `seats` (its accounts that spent, `(none)` not among them) and `perSeatUsd` (their equivalent over them), `seatFeesUsd` and `seatValue` (of the seats that have a fee). Counts only. 400: a bad query.', query: usageValueQuery, returns: '`UsageValue`', errors: [400] },
];

export function usageValueOf(t: Pick<TenantParts, 'store'>, query: unknown, now: Date): UsageValue {
  const { months: n } = parseWith(usageValueQuery, query);
  return usageValueOfMonths(t.store, usageValueMonths(now, n));
}

/** The value metrics of a user's store over `months` (`YYYY-MM`, oldest first); also the Financials view's subscription value (issue #3022 part 6). */
export function usageValueOfMonths(store: TenantParts['store'], months: readonly string[]): UsageValue {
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

export function usageValueRoutes(app: FastifyInstance, o: { tenant: (req: FastifyRequest) => Pick<TenantParts, 'store'>; clock: Clock }): void {
  app.get('/api/usage/value', async (req): Promise<UsageValue> => usageValueOf(o.tenant(req), req.query, o.clock.now()));
}
