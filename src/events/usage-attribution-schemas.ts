// Usage attribution's event (issue #3021 part 2, design.md "Usage attribution"): an admin changed the projects. Part of
// EVENT_SCHEMAS (schemas.ts), with its docs (docs.ts) and example (examples.ts).
import { z } from 'zod';
import { USAGE_ATTRIBUTION } from '../domain/usage-attribution.ts';

export const USAGE_ATTRIBUTION_EVENT_SCHEMAS = {
  'usage_attribution.settings_changed': z.strictObject({ from: USAGE_ATTRIBUTION, to: USAGE_ATTRIBUTION, by: z.string() }),
} as const;

/** Its part of the event reference (docs.ts). */
export const USAGE_ATTRIBUTION_EVENT_DOCS = {
  'usage_attribution.settings_changed': 'An admin changed the projects spend is attributed to (issue #3021 part 2): `projects`, in order, each with the `repos` (globs), `labels` and `sources` that put a job in it, its `owner` and default `tags`; `labels`: whether item labels (`project:<name>`, `<tag key>:<value>`) count. `from` and `to`, each whole. Attribution is read at each read, so the change also regroups earlier spend.',
} as const;

/** Its example (examples.ts). */
export const USAGE_ATTRIBUTION_EVENT_EXAMPLES = {
  'usage_attribution.settings_changed': { from: { projects: [], labels: true }, to: { projects: [{ name: 'storefront', repos: ['acme/shop-*'], owner: 'lead@example.com', tags: { team: 'web' } }], labels: true }, by: 'admin' },
} as const;
