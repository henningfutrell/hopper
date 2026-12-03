// A model call priced by the price book (issue #3021 part 5): reasoning tokens at their own price, and the multipliers of
// fast mode, a batch or flex service tier and a region. The usage events take their cost from it, with the user's book.
import { describe, expect, it } from 'vitest';
import { pricingOf, SHIPPED_PRICING, USAGE_PRICING, type ModelPrice } from '../../src/domain/price-book.ts';
import { sessionTokenUse } from '../../src/domain/token-usage.ts';
import { callCostUsd, pricedEvent, usageEvent } from '../../src/domain/usage-events.ts';

const M = 1_000_000;
const price = (o: Partial<ModelPrice> = {}): ModelPrice => ({ model: 'gpt-9', provider: 'openai', validFrom: '2026-01-01', input: 1, output: 10, cacheRead: 0.1, cacheWrite5m: 1.25, cacheWrite1h: 2, ...o });
const call = { input: 0, output: M, cacheRead: 0, cacheWrite: 0 };
const AT = { jobId: 'j1', session: 's1', harness: 'codex', source: 'print', readAt: '2026-12-02T10:00:00.000Z' } as const;

describe('a model call priced by the price book', () => {
  it('ships fast mode at 2 × on the models that offer it, and a batch at 0.5 × on every Claude model', () => {
    expect(SHIPPED_PRICING.priceOf('claude-opus-5-5')).toMatchObject({ fast: 2, batch: 0.5 });
    expect(SHIPPED_PRICING.priceOf('claude-fable-5-2')).toMatchObject({ input: 8, output: 40, cacheRead: 0.2, fast: 2, batch: 0.5 });
    expect(SHIPPED_PRICING.priceOf('claude-haiku-5-5')).toMatchObject({ input: 0.1, output: 0.5, batch: 0.5 });
    expect(SHIPPED_PRICING.priceOf('claude-sonnet-4-5')?.fast).toBeUndefined();
    expect(callCostUsd('claude-opus-5-5', { ...call, speed: 'fast' })).toBe(40);
    expect(callCostUsd('claude-opus-5-5', { ...call, serviceTier: 'batch' })).toBe(10);
    // A model with no fast price is priced at its standard price: the book names no other.
    expect(callCostUsd('claude-sonnet-4-5', { ...call, speed: 'fast' })).toBe(15);
  });

  it('prices reasoning tokens, a part of the output, at their own price; with none set, at the output price', () => {
    const p = pricingOf({ prices: [price({ reasoning: 4 })], accounts: [] });
    expect(callCostUsd('gpt-9', { ...call, reasoning: M / 2 }, p)).toBe(5 + 2);
    expect(callCostUsd('gpt-9', { ...call, reasoning: M / 2 }, pricingOf({ prices: [price()], accounts: [] }))).toBe(10);
    // Reasoning counted above the output is capped at it.
    expect(callCostUsd('gpt-9', { ...call, output: 10, reasoning: 99 }, p)).toBe(10 * 4 / M);
  });

  it('multiplies by the region always, and by the speed or service tier the call names, else by nothing', () => {
    const p = pricingOf({ prices: [price({ region: 1.1, fast: 6, flex: 0.5 })], accounts: [] });
    expect(callCostUsd('gpt-9', call, p)).toBeCloseTo(11);
    expect(callCostUsd('gpt-9', { ...call, speed: 'fast' }, p)).toBeCloseTo(66);
    expect(callCostUsd('gpt-9', { ...call, serviceTier: 'flex' }, p)).toBeCloseTo(5.5);
    expect(callCostUsd('gpt-9', { ...call, speed: 'standard', serviceTier: 'priority' }, p)).toBeCloseTo(11);
    expect(callCostUsd('gpt-10', call, p)).toBeUndefined();
  });

  it('keeps an event\'s cost from the user\'s book at the time of the call', () => {
    const p = pricingOf({ prices: [price({ validFrom: '2026-12-02', output: 20 }), price()], accounts: [] });
    const at = (t: string) => usageEvent({ id: 'r1', model: 'gpt-9', at: t, ...call }, AT, p)?.costUsd;
    expect(at('2026-12-01T10:00:00.000Z')).toBe(10);
    expect(at('2026-12-02T10:00:00.000Z')).toBe(20);
    expect(usageEvent({ id: 'r1', model: 'gpt-9', ...call }, AT)?.costUsd).toBeUndefined();
  });

  it('reprices a kept event at a read with the book as it is now: a back-dated price changes it, an unpriced model has no cost', () => {
    const kept = usageEvent({ id: 'r1', model: 'gpt-9', at: '2026-12-01T10:00:00.000Z', ...call, reasoning: M / 2 }, AT, pricingOf({ prices: [price()], accounts: [] }))!;
    expect(kept.costUsd).toBe(10);
    expect(pricedEvent(kept, pricingOf({ prices: [price({ reasoning: 30 })], accounts: [] })).costUsd).toBe(5 + 15);
    expect(pricedEvent(kept, SHIPPED_PRICING)).not.toHaveProperty('costUsd');
  });

  it('takes a Claude call\'s speed from its session log', () => {
    const line = JSON.stringify({ type: 'assistant', requestId: 'req_1', timestamp: '2026-12-02T09:00:00.000Z', message: { id: 'm1', model: 'claude-opus-5-5', usage: { input_tokens: 1, output_tokens: 2, speed: 'fast' } } });
    expect(sessionTokenUse(line).calls?.[0]).toMatchObject({ id: 'req_1', speed: 'fast' });
    const e = usageEvent(sessionTokenUse(line).calls![0]!, { ...AT, harness: 'claude-code', source: 'log' });
    expect(e).toMatchObject({ speed: 'fast', costUsd: (1 * 4 + 2 * 20) * 2 / M });
  });

  it('checks a price\'s reasoning price and multipliers', () => {
    expect(USAGE_PRICING.safeParse({ prices: [price({ reasoning: 4, fast: 2, flex: 0.5, batch: 0.5, region: 1.1 })], accounts: [] }).success).toBe(true);
    expect(USAGE_PRICING.safeParse({ prices: [price({ fast: 0 })], accounts: [] }).success).toBe(false);
    expect(USAGE_PRICING.safeParse({ prices: [price({ region: 101 })], accounts: [] }).success).toBe(false);
  });
});
