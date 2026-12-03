// Reconciliation (issue #3021 part 3): the ledger's cost of each usage-based account and day beside the Analytics API's
// daily report of it, and the difference, so drift in the price book or the parser shows.
import { describe, expect, it } from 'vitest';
import { pricingOf } from '../../src/domain/price-book.ts';
import type { TokenLedgerEntry } from '../../src/domain/token-usage.ts';
import type { DailyUsage } from '../../src/domain/usage.ts';
import { reconcileUsage } from '../../src/domain/usage-reconciliation.ts';

const row = (account: string, last: string, model = 'claude-opus-5-5', input = 1_000_000): TokenLedgerEntry =>
  ({ jobId: 'j1', session: `s-${account}-${last}-${model}`, readAt: last, last, account, model, turns: 1, input, output: 0, cacheRead: 0, cacheWrite: 0 });
const report = (account: string, date: string, costCents: number, input = 1_000_000): DailyUsage => ({
  account, date, costCents, tokens: { input, output: 0, cacheRead: 0, cacheCreation: 0 }, sessions: 1, commits: 0, pullRequests: 0,
  linesAdded: 0, linesRemoved: 0, toolActions: { accepted: 0, rejected: 0 },
});
const range = { from: '2026-11-28', to: '2026-11-30' };

describe('reconcileUsage', () => {
  it('puts each usage-based account and day beside its report, with the difference', () => {
    const daily = [report('ent@example.com', '2026-11-29', 350), report('ent@example.com', '2026-11-30', 400)];
    const pricing = pricingOf(undefined, new Set(['ent@example.com']));
    const entries = [row('ent@example.com', '2026-11-29T10:00:00.000Z'), row('ent@example.com', '2026-11-30T10:00:00.000Z'), row('ent@example.com', '2026-11-28T10:00:00.000Z')];
    const r = reconcileUsage(entries, daily, pricing, range);
    expect(r.accounts).toEqual(['ent@example.com']);
    expect(r.rows).toEqual([
      { account: 'ent@example.com', date: '2026-11-28', ledgerUsd: 4, reportUsd: undefined, differenceUsd: undefined, ledgerTokens: 1_000_000, reportTokens: undefined, costKnown: true, unpricedTokens: 0 },
      { account: 'ent@example.com', date: '2026-11-29', ledgerUsd: 4, reportUsd: 3.5, differenceUsd: 0.5, ledgerTokens: 1_000_000, reportTokens: 1_000_000, costKnown: true, unpricedTokens: 0 },
      { account: 'ent@example.com', date: '2026-11-30', ledgerUsd: 4, reportUsd: 4, differenceUsd: 0, ledgerTokens: 1_000_000, reportTokens: 1_000_000, costKnown: true, unpricedTokens: 0 },
    ]);
    // A day with no report has no difference, and counts in neither side of the total.
    expect(r.total).toEqual({ ledgerUsd: 8, reportUsd: 7.5, differenceUsd: 0.5 });
  });

  it('leaves out subscription and api-key accounts, and days out of the range', () => {
    const pricing = pricingOf({ prices: [], accounts: [{ account: 'key@example.com', mode: 'api-key' }] }, new Set(['ent@example.com']));
    const entries = [row('key@example.com', '2026-11-29T10:00:00.000Z'), row('max@example.com', '2026-11-29T10:00:00.000Z'), row('ent@example.com', '2026-12-01T10:00:00.000Z')];
    const r = reconcileUsage(entries, [report('ent@example.com', '2026-11-27', 100)], pricing, range);
    expect(r.accounts).toEqual(['ent@example.com']);
    expect(r.rows).toEqual([]);
    expect(r.total).toEqual({ ledgerUsd: 0, reportUsd: 0, differenceUsd: 0 });
  });

  it('says a day with an unpriced model is not known, and keeps its unpriced tokens', () => {
    const pricing = pricingOf({ prices: [], accounts: [{ account: 'ent@example.com', mode: 'usage-based' }] });
    const entries = [row('ent@example.com', '2026-11-30T10:00:00.000Z', 'gpt-9', 500)];
    const r = reconcileUsage(entries, [report('ent@example.com', '2026-11-30', 10, 500)], pricing, range);
    expect(r.rows).toEqual([{ account: 'ent@example.com', date: '2026-11-30', ledgerUsd: 0, reportUsd: 0.1, differenceUsd: -0.1, ledgerTokens: 500, reportTokens: 500, costKnown: false, unpricedTokens: 500 }]);
  });
});
