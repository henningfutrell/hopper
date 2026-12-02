// The price book's event (issue #3021, design.md "The price book"): an admin changed the user's own prices or the
// accounts' billing modes. Part of EVENT_SCHEMAS (schemas.ts), with its docs (docs.ts) and example (examples.ts).
import { z } from 'zod';
import { USAGE_PRICING } from '../domain/price-book.ts';

const repriced = z.array(z.strictObject({ model: z.string(), validFrom: z.string() }));

export const USAGE_PRICING_EVENT_SCHEMAS = {
  'usage_pricing.settings_changed': z.strictObject({ from: USAGE_PRICING, to: USAGE_PRICING, repriced: repriced.optional(), by: z.string() }),
} as const;

/** Its part of the event reference (docs.ts). */
export const USAGE_PRICING_EVENT_DOCS = {
  'usage_pricing.settings_changed': 'An admin changed the price book or the billing modes (issue #3021): the user\'s own prices (`prices`: each model\'s US dollars per million tokens from its `validFrom` day) and each account\'s billing (`accounts`: `mode` `subscription`, `usage-based` or `api-key`, and `seatFeeUsd`). `from` and `to`, each whole. `repriced`: each price added, changed or removed whose `validFrom` is before the day of the change, so spend already kept is priced again; absent: none was.',
} as const;

const PRICE = { model: 'claude-opus-5-5', provider: 'anthropic', validFrom: '2026-12-01', input: 3.5, output: 18, cacheRead: 0.18, cacheWrite5m: 4.375, cacheWrite1h: 7 };

/** Its example (examples.ts). */
export const USAGE_PRICING_EVENT_EXAMPLES = {
  'usage_pricing.settings_changed': { from: { prices: [], accounts: [] }, to: { prices: [PRICE], accounts: [{ account: 'seat@example.com', mode: 'usage-based' }] }, repriced: [{ model: 'claude-opus-5-5', validFrom: '2026-12-01' }], by: 'admin' },
} as const;
