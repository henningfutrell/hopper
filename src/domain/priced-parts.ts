// A ledger row's price parts (issue #3021 part 6, design.md "Prices per call: reasoning, speed and region"): the part of a
// model's use in a session that its usage events price apart from a plain token — calls at fast speed, of the flex or batch
// service tier, and reasoning tokens —, summed by speed and service tier and kept on the row. The row's cost is its parts
// priced as calls (`callCostUsd`) plus the rest at the plain price, all times the price's region, so the job page, the
// ledger's totals and every group count fast mode, batch and reasoning as each call did. Kept with the row, not read from
// the events at each read: the events' retention removes calls, and a row's cost does not change when they go. Pure.
import { PRICE_MULTIPLIERS, type Pricing } from './price-book.ts';
import type { ModelTokenUse, SessionTokenUse, TokenCounts } from './token-usage.ts';
import { callCostUsd, type PricedCall } from './usage-events.ts';

/** A part of a model's use priced apart: its counts, its reasoning, and the speed or service tier that names a multiplier. */
export type PricedPart = TokenCounts & { reasoning?: number; speed?: string; serviceTier?: string };

const named = (v: string | undefined): string | undefined => (v !== undefined && (PRICE_MULTIPLIERS as readonly string[]).includes(v) ? v : undefined);
const zero = (): TokenCounts => ({ input: 0, output: 0, cacheRead: 0, cacheWrite: 0 });

function add(a: TokenCounts, b: TokenCounts): TokenCounts {
  const hour = (a.cacheWrite1h ?? 0) + (b.cacheWrite1h ?? 0);
  return { input: a.input + b.input, output: a.output + b.output, cacheRead: a.cacheRead + b.cacheRead, cacheWrite: a.cacheWrite + b.cacheWrite, ...(hour ? { cacheWrite1h: hour } : {}) };
}

/**
 * The calls (or parts) priced apart, summed by speed and service tier: a speed or tier that names no multiplier (`standard`,
 * `priority`) is plain, and a plain call with no reasoning is no part. Reasoning is at most a call's output.
 */
export function pricedParts(calls: readonly PricedCall[]): PricedPart[] {
  const groups = new Map<string, PricedPart>();
  for (const c of calls) {
    const speed = named(c.speed), tier = named(c.serviceTier), reasoning = Math.min(c.reasoning ?? 0, c.output);
    if (!speed && !tier && !reasoning) continue;
    const key = `${speed ?? ''}|${tier ?? ''}`, was = groups.get(key);
    const r = (was?.reasoning ?? 0) + reasoning;
    groups.set(key, { ...add(was ?? zero(), c), ...(r ? { reasoning: r } : {}), ...(speed ? { speed } : {}), ...(tier ? { serviceTier: tier } : {}) });
  }
  return [...groups].sort(([a], [b]) => a.localeCompare(b)).map(([, p]) => p);
}

/** A session's use with each model's price parts, from its calls; a model whose calls are all plain has none. */
export function withPricedParts(use: SessionTokenUse): SessionTokenUse {
  const calls = use.calls ?? [];
  return { ...use, models: use.models.map((m) => { const parts = pricedParts(calls.filter((c) => c.model === m.model)); return parts.length ? { ...m, parts } : m; }) };
}

/** The price parts of the same model's uses, summed again: a print-mode turn's added to its session's. */
export const mergedParts = (uses: readonly ModelTokenUse[]): PricedPart[] => pricedParts(uses.flatMap((u) => u.parts ?? []));

/**
 * The list-price equivalent in US dollars of a model's use at the price valid on the day of `at`: its parts priced as calls,
 * the rest at the plain price, all times the price's region. Undefined: no price.
 */
export function useCostUsd(model: string, u: TokenCounts & { parts?: readonly PricedPart[] | undefined }, pricing: Pricing, at?: string): number | undefined {
  const parts = u.parts ?? [], sum = parts.reduce(add, zero()), left = (a: number, b: number) => Math.max(0, a - b);
  const hour = left(u.cacheWrite1h ?? 0, sum.cacheWrite1h ?? 0);
  const rest: TokenCounts = { input: left(u.input, sum.input), output: left(u.output, sum.output), cacheRead: left(u.cacheRead, sum.cacheRead), cacheWrite: left(u.cacheWrite, sum.cacheWrite), ...(hour ? { cacheWrite1h: hour } : {}) };
  const plain = callCostUsd(model, rest, pricing, at);
  return plain === undefined ? undefined : parts.reduce((total, p) => total + (callCostUsd(model, p, pricing, at) ?? 0), plain);
}
