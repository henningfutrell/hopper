// Reconciliation's read (issue #3021 part 3, design.md "Reconciliation"): GET /api/usage/reconciliation?days=N, the
// request's user's usage-based accounts, each UTC day of the N up to yesterday: the token ledger's cost beside the
// Analytics API's daily report of it, and the difference. Counts only. Read only.
import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { Clock } from '../domain/ports.ts';
import { dailyUsageRange } from '../domain/daily-usage.ts';
import { reconcileUsage, type UsageReconciliation } from '../domain/usage-reconciliation.ts';
import { pricingOfStore } from '../engine/usage-pricing.ts';
import { dailyUsageQuery } from './daily-usage.ts';
import { parseWith } from './errors.ts';
import type { Operation } from './openapi-operation.ts';
import type { TenantParts } from './tenants.ts';

export const USAGE_RECONCILIATION_OPERATIONS: Operation[] = [
  { method: 'get', path: '/api/usage/reconciliation', tag: 'Machines and usage', summary: 'The token ledger beside the Analytics API\'s daily report', description: 'Issue #3021 part 3. For each usage-based account (`GET /api/usage/pricing`), each UTC day of `days` up to yesterday: `ledgerUsd` (the token ledger\'s cost of the day, priced by the price book: on a usage-based account the billed cost) and `ledgerTokens`, `reportUsd` and `reportTokens` (what the Analytics API\'s daily report says, issue #2966; absent: no report that day) and `differenceUsd` (ledger minus report, to the cent). `costKnown` false: a model of the day has no price, and its `unpricedTokens` count no cost. `total`: the days that have a report only. The report counts all of the account\'s use, also work outside the hopper: a ledger below the report is not by itself drift; a ledger above it is. Counts only.', query: dailyUsageQuery, returns: '`UsageReconciliation`', errors: [400] },
];

export function usageReconciliation(t: Pick<TenantParts, 'store'>, query: unknown, now: Date): UsageReconciliation {
  const { days } = parseWith(dailyUsageQuery, query);
  const range = dailyUsageRange(now, days);
  const daily = t.store.dailyUsage.since(range.from);
  return reconcileUsage(t.store.tokenLedger.list({ since: `${range.from}T00:00:00.000Z` }), daily, pricingOfStore(t.store), range);
}

export function usageReconciliationRoutes(app: FastifyInstance, o: { tenant: (req: FastifyRequest) => Pick<TenantParts, 'store'>; clock: Clock }): void {
  app.get('/api/usage/reconciliation', async (req): Promise<UsageReconciliation> => usageReconciliation(o.tenant(req), req.query, o.clock.now()));
}
