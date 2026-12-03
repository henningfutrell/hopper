// The price book and billing modes (issue #3021): the shipped list prices, a user's own dated prices over them, the
// billing mode of each account, and the two cost figures of the token ledger: list-price equivalent and billed.
import { describe, expect, it } from 'vitest';
import { pricingOf, repricedBy, SHIPPED_PRICING, USAGE_PRICING, type ModelPrice } from '../../src/domain/price-book.ts';
import { estimatedCostUsd, jobTokenView, sumTokenUse, tokenRollup, type TokenLedgerEntry } from '../../src/domain/token-usage.ts';

const price = (o: Partial<ModelPrice> = {}): ModelPrice => ({ model: 'claude-opus-5-5', provider: 'anthropic', validFrom: '2026-12-01', input: 1, output: 2, cacheRead: 0.1, cacheWrite5m: 1.25, cacheWrite1h: 2, ...o });
const row = (o: Partial<TokenLedgerEntry>): TokenLedgerEntry => ({ jobId: 'j1', session: 's1', readAt: '2026-11-20T10:00:00.000Z', model: 'claude-opus-5-5', turns: 1, input: 1_000_000, output: 0, cacheRead: 0, cacheWrite: 0, ...o });

describe('the price book', () => {
  it('ships the list prices of Claude models: a cache write is 1.25 × input, an hour 2 ×', () => {
    expect(SHIPPED_PRICING.priceOf('claude-opus-5-5')).toMatchObject({ provider: 'anthropic', input: 4, output: 20, cacheRead: 0.2, cacheWrite5m: 5, cacheWrite1h: 8 });
    expect(SHIPPED_PRICING.priceOf('us.anthropic.claude-sonnet-4-5-20250929')?.model).toBe('claude-sonnet-4-5');
    expect(estimatedCostUsd('claude-opus-5-5', { input: 1_000_000, output: 1_000_000, cacheRead: 0, cacheWrite: 1_000_000, cacheWrite1h: 500_000 })).toBe(4 + 20 + 2.5 + 4);
    expect(SHIPPED_PRICING.priceOf('gpt-9')).toBeUndefined();
  });

  it('prices a row at the price valid on the day of its last counted message: a new price changes later spend only', () => {
    const p = pricingOf({ prices: [price({ input: 1 })], accounts: [] });
    expect(sumTokenUse([row({ last: '2026-11-30T23:59:00.000Z' })], p).cost.equivalentUsd).toBe(4);
    expect(sumTokenUse([row({ last: '2026-12-01T00:00:00.000Z' })], p).cost.equivalentUsd).toBe(1);
    // With no `last`, its read time.
    expect(sumTokenUse([row({ readAt: '2026-12-02T00:00:00.000Z' })], p).cost.equivalentUsd).toBe(1);
  });

  it('lets a user\'s price win over the shipped one on the same day, and adds a model the list does not know', () => {
    const p = pricingOf({ prices: [price({ validFrom: '2000-01-01', input: 3 }), price({ model: 'gpt-9', provider: 'openai', validFrom: '2026-01-01', input: 2 })], accounts: [] });
    expect(p.priceOf('claude-opus-5-5', '2026-11-01T00:00:00.000Z')?.input).toBe(3);
    expect(p.priceOf('gpt-9', '2026-11-01T00:00:00.000Z')).toMatchObject({ provider: 'openai', input: 2 });
    expect(p.priceOf('gpt-9', '2025-12-31T00:00:00.000Z')).toBeUndefined();
  });

  it('counts a model with no price as unpriced tokens, never as a known zero cost', () => {
    const t = sumTokenUse([row({}), row({ model: 'gpt-9', input: 300, output: 200 })]);
    expect(t.cost).toEqual({ equivalentUsd: 4, billedUsd: 0, costKnown: false, unpricedTokens: 500 });
    expect(t.costKnown).toBe(false);
    expect(t.costUsd).toBe(4);
  });

  it('bills only the accounts whose billing mode bills tokens; a detected usage-based account is billed', () => {
    const p = pricingOf({ prices: [], accounts: [{ account: 'key@example.com', mode: 'api-key' }, { account: 'max@example.com', mode: 'subscription', seatFeeUsd: 200 }] }, new Set(['seat@example.com', 'max@example.com']));
    expect(p.modeOf('seat@example.com')).toBe('usage-based');
    expect(p.modeOf('max@example.com')).toBe('subscription');
    expect(p.modeOf('other@example.com')).toBe('subscription');
    expect(p.modeOf(undefined)).toBe('subscription');
    const rows = [row({ account: 'key@example.com' }), row({ account: 'seat@example.com', jobId: 'j2' }), row({ account: 'max@example.com', jobId: 'j3' }), row({ jobId: 'j4' })];
    expect(sumTokenUse(rows, p).cost).toEqual({ equivalentUsd: 16, billedUsd: 8, costKnown: true, unpricedTokens: 0 });
    expect(jobTokenView('j1', [rows[0]!], p).billingModes).toEqual(['api-key']);
  });

  it('sums the groups of each new group to the same total as by day', () => {
    const p = pricingOf({ prices: [], accounts: [{ account: 'key@example.com', mode: 'api-key' }] });
    const rows = [row({ account: 'key@example.com', last: '2026-11-01T00:00:00.000Z' }), row({ jobId: 'j2', model: 'claude-haiku-4-5', last: '2026-11-02T00:00:00.000Z' }), row({ jobId: 'j3', model: 'gpt-9' })];
    const facts = (id: string) => ({ harness: id === 'j1' ? 'herdr-claude' : 'codex' });
    const sum = (by: Parameters<typeof tokenRollup>[1]) => {
      const groups = tokenRollup(rows, by, facts, undefined, p);
      return { equivalentUsd: groups.reduce((n, g) => n + g.cost.equivalentUsd, 0), billedUsd: groups.reduce((n, g) => n + g.cost.billedUsd, 0), unpricedTokens: groups.reduce((n, g) => n + g.cost.unpricedTokens, 0) };
    };
    for (const by of ['harness', 'provider', 'billing_mode', 'model'] as const) expect(sum(by)).toEqual(sum('day'));
    expect(tokenRollup(rows, 'billing_mode', facts, undefined, p).map((g) => [g.key, g.cost.billedUsd])).toEqual([['api-key', 4], ['subscription', 0]]);
    expect(tokenRollup(rows, 'provider', facts, undefined, p).map((g) => g.key).sort()).toEqual(['(none)', 'anthropic']);
    expect(tokenRollup(rows, 'harness', facts, undefined, p).map((g) => g.key)).toEqual(['herdr-claude', 'codex']);
  });

  it('names each price a change adds, changes or removes before today: it reprices kept spend', () => {
    const today = '2026-12-02';
    expect(repricedBy([], [price({ validFrom: '2026-12-02' }), price({ validFrom: '2026-12-09' })], today)).toEqual([]);
    expect(repricedBy([], [price({ validFrom: '2026-12-01' })], today)).toEqual([{ model: 'claude-opus-5-5', validFrom: '2026-12-01' }]);
    expect(repricedBy([price()], [price()], today)).toEqual([]);
    expect(repricedBy([price()], [price({ output: 3 })], today)).toEqual([{ model: 'claude-opus-5-5', validFrom: '2026-12-01' }]);
    expect(repricedBy([price()], [], today)).toEqual([{ model: 'claude-opus-5-5', validFrom: '2026-12-01' }]);
  });

  it('refuses two prices of one model and day, and an account named twice', () => {
    expect(USAGE_PRICING.safeParse({ prices: [price(), price({ model: 'claude-opus-5-5-20261101' })], accounts: [] }).success).toBe(false);
    expect(USAGE_PRICING.safeParse({ prices: [], accounts: [{ account: 'a@example.com', mode: 'api-key' }, { account: 'a@example.com', mode: 'subscription' }] }).success).toBe(false);
    expect(USAGE_PRICING.safeParse({ prices: [price({ input: -1 })], accounts: [] }).success).toBe(false);
    expect(USAGE_PRICING.safeParse({ prices: [price()], accounts: [{ account: 'a@example.com', mode: 'usage-based', seatFeeUsd: 30 }] }).success).toBe(true);
  });
});
