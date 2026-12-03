// The price book's event (issue #3021, design.md "The price book"): an admin changed the user's own prices or the
// accounts' billing modes; and usage attribution's (part 2, design.md "Usage attribution"): an admin changed the projects.
// Part of EVENT_SCHEMAS (schemas.ts), with their docs (docs.ts) and examples (examples.ts).
import { z } from 'zod';
import { USAGE_PRICING } from '../domain/price-book.ts';
import { USAGE_ATTRIBUTION } from '../domain/usage-attribution.ts';

const repriced = z.array(z.strictObject({ model: z.string(), validFrom: z.string() }));

export const USAGE_PRICING_EVENT_SCHEMAS = {
  'usage_pricing.settings_changed': z.strictObject({ from: USAGE_PRICING, to: USAGE_PRICING, repriced: repriced.optional(), by: z.string() }),
  'usage_attribution.settings_changed': z.strictObject({ from: USAGE_ATTRIBUTION, to: USAGE_ATTRIBUTION, by: z.string() }),
} as const;

/** Its part of the event reference (docs.ts). */
export const USAGE_PRICING_EVENT_DOCS = {
  'usage_pricing.settings_changed': 'An admin changed the price book or the billing modes (issue #3021): the user\'s own prices (`prices`: each model\'s US dollars per million tokens from its `validFrom` day) and each account\'s billing (`accounts`: `mode` `subscription`, `usage-based` or `api-key`, and `seatFeeUsd`). `from` and `to`, each whole. `repriced`: each price added, changed or removed whose `validFrom` is before the day of the change, so spend already kept is priced again; absent: none was.',
  'usage_attribution.settings_changed': 'An admin changed the projects spend is attributed to (issue #3021 part 2): `projects`, in order, each with the `repos` (globs), `labels` and `sources` that put a job in it, its `owner` and default `tags`; `labels`: whether item labels (`project:<name>`, `<tag key>:<value>`) count. `from` and `to`, each whole. Attribution is read at each read, so the change also regroups earlier spend.',
} as const;

const PRICE = { model: 'claude-opus-5-5', provider: 'anthropic', validFrom: '2026-12-01', input: 3.5, output: 18, cacheRead: 0.18, cacheWrite5m: 4.375, cacheWrite1h: 7 };

/** Its example (examples.ts). */
export const USAGE_PRICING_EVENT_EXAMPLES = {
  'usage_pricing.settings_changed': { from: { prices: [], accounts: [] }, to: { prices: [PRICE], accounts: [{ account: 'seat@example.com', mode: 'usage-based' }] }, repriced: [{ model: 'claude-opus-5-5', validFrom: '2026-12-01' }], by: 'admin' },
  'usage_attribution.settings_changed': { from: { projects: [], labels: true }, to: { projects: [{ name: 'storefront', repos: ['acme/shop-*'], owner: 'lead@example.com', tags: { team: 'web' } }], labels: true }, by: 'admin' },
} as const;
