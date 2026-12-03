// A ledger row's price parts (issue #3021 part 6): the calls of a session that its price book prices apart — fast speed,
// the flex or batch tier, reasoning — kept on the row, so the ledger's totals, its groups and the job page count them as
// the usage events do, and every group still sums to the same total.
import { describe, expect, it } from 'vitest';
import { pricingOf, SHIPPED_PRICING, type ModelPrice } from '../../src/domain/price-book.ts';
import { mergedParts, pricedParts, useCostUsd, withPricedParts } from '../../src/domain/priced-parts.ts';
import { jobTokenView, sessionTokenUse, sumTokenUse, tokenRollup, withTurnUse, type TokenLedgerEntry } from '../../src/domain/token-usage.ts';
import { partsOf } from '../../src/store/token-ledger.ts';

const M = 1_000_000;
const plain = { input: 0, output: M, cacheRead: 0, cacheWrite: 0 };
const line = (id: string, usage: Record<string, unknown>) => JSON.stringify({ type: 'assistant', timestamp: '2026-12-02T10:00:00.000Z', requestId: id, message: { id, model: 'claude-opus-5-5', usage: { input_tokens: 0, output_tokens: M, ...usage } } });

describe('price parts', () => {
  it('sums the calls priced apart by speed and tier, and passes over plain calls', () => {
    expect(pricedParts([
      { ...plain, speed: 'fast' }, { ...plain, speed: 'fast', reasoning: 10 }, { ...plain, serviceTier: 'batch' },
      { ...plain, speed: 'standard', serviceTier: 'priority' }, { ...plain, reasoning: 2 * M },
    ])).toEqual([
      { ...plain, reasoning: M },
      { ...plain, serviceTier: 'batch' },
      { input: 0, output: 2 * M, cacheRead: 0, cacheWrite: 0, reasoning: 10, speed: 'fast' },
    ]);
  });

  it('takes each model\'s parts from a session log, and prices a fast call at 2 × in the ledger', () => {
    const use = withPricedParts(sessionTokenUse([line('r1', { speed: 'fast' }), line('r2', {}), line('r3', { service_tier: 'batch' })].join('\n')));
    expect(use.models[0]!.parts).toEqual([{ ...plain, serviceTier: 'batch' }, { ...plain, speed: 'fast' }]);
    const row: TokenLedgerEntry = { ...use.models[0]!, jobId: 'j1', session: 's1', readAt: '2026-12-02T10:00:00.000Z', last: '2026-12-02T10:00:00.000Z' };
    // Opus 5.5 output: 20 a million. Plain 20, fast 40, batch 10.
    expect(sumTokenUse([row]).cost.equivalentUsd).toBe(70);
    expect(jobTokenView('j1', [row]).total.costUsd).toBe(70);
    expect(jobTokenView('j1', [row]).models[0]!.costUsd).toBe(70);
    const day = tokenRollup([row], 'day', () => undefined), model = tokenRollup([row], 'model', () => undefined);
    expect(day[0]!.costUsd).toBe(70);
    expect(model[0]!.costUsd).toBe(70);
    // A row with no parts: the plain price, as before.
    const { parts: _, ...bare } = row;
    expect(sumTokenUse([bare]).cost.equivalentUsd).toBe(60);
  });

  it('prices reasoning at its own price, the region on every token, and a price from a later day only later', () => {
    const price = (o: Partial<ModelPrice>): ModelPrice => ({ model: 'gpt-9', provider: 'openai', validFrom: '2026-01-01', input: 1, output: 10, cacheRead: 0.1, cacheWrite5m: 1.25, cacheWrite1h: 2, ...o });
    const p = pricingOf({ prices: [price({ reasoning: 4, region: 2 }), price({ validFrom: '2026-12-01', output: 20 })], accounts: [] });
    const use = { input: M, output: 2 * M, cacheRead: 0, cacheWrite: 0, parts: [{ ...plain, reasoning: M }] };
    expect(useCostUsd('gpt-9', use, p, '2026-11-30T00:00:00.000Z')).toBe((1 + 10 + 4) * 2);
    expect(useCostUsd('gpt-9', use, p, '2026-12-02T00:00:00.000Z')).toBe(1 + 20 + 20);
    expect(useCostUsd('gpt-10', use, p)).toBeUndefined();
  });

  it('keeps an unpriced model unpriced, with its tokens counted', () => {
    const row = { model: 'gpt-10', turns: 1, ...plain, parts: [{ ...plain, speed: 'fast' }] };
    expect(sumTokenUse([row], SHIPPED_PRICING).cost).toEqual({ equivalentUsd: 0, billedUsd: 0, costKnown: false, unpricedTokens: M });
  });

  it('adds a print-mode turn\'s parts to its session\'s', () => {
    const before = [{ jobId: 'j1', session: 's1', readAt: '2026-12-02T10:00:00.000Z', model: 'claude-opus-5-5', turns: 1, ...plain, parts: [{ ...plain, speed: 'fast' }] }];
    const turn = withPricedParts({ models: [{ model: 'claude-opus-5-5', turns: 1, ...plain }], calls: [{ id: 't1', model: 'claude-opus-5-5', ...plain, speed: 'fast' }] });
    const whole = withTurnUse(before, turn);
    expect(whole.models[0]!.parts).toEqual([{ input: 0, output: 2 * M, cacheRead: 0, cacheWrite: 0, speed: 'fast' }]);
    expect(mergedParts([])).toEqual([]);
  });

  it('reads the parts a row keeps: counts and words only', () => {
    expect(partsOf(JSON.stringify([{ ...plain, speed: 'fast', reasoning: 5, serviceTier: 'Not A Word', extra: 'x' }]))).toEqual([{ ...plain, speed: 'fast', reasoning: 5 }]);
    expect(partsOf(null)).toEqual([]);
    expect(partsOf('not json')).toEqual([]);
  });
});
