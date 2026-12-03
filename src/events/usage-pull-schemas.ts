// The usage pull's events (issue #3076 part 2, design.md "Usage pull"): an admin's change of the usage pull settings. Part
// of EVENT_SCHEMAS (schemas.ts), with their docs (docs.ts) and examples (examples.ts).
import { z } from 'zod';
import { DEFAULT_USAGE_PULL_SETTINGS, USAGE_PULL_FORMATS } from '../domain/usage-pull-settings.ts';
import { USAGE_GRAINS, USAGE_RANGES } from '../domain/usage-stats.ts';

const strict = z.strictObject;
const settings = strict({
  defaultRange: z.enum(USAGE_RANGES), defaultGrain: z.enum(USAGE_GRAINS), defaultFormat: z.enum(USAGE_PULL_FORMATS),
  pageSize: z.number().int(), pageMax: z.number().int(), maxBuckets: z.number().int(), followSeconds: z.number().int(),
  metrics: strict({ loopback: z.boolean(), lan: z.boolean(), range: z.enum(USAGE_RANGES) }),
});

export const USAGE_PULL_EVENT_SCHEMAS = {
  'usage_pull.settings_changed': strict({ from: settings, to: settings, by: z.string() }),
} as const;

export const USAGE_PULL_EVENT_DOCS = {
  'usage_pull.settings_changed': 'An admin changed the usage pull settings (issue #3076 part 2), from Settings → Usage pull or the API: the default range, grain or format of the usage stats and the usage pull, the page size or its cap, the most buckets, the follow interval, or the usage metrics (on loopback, across the LAN, their range). Applies from the next read.',
} as const;

export const USAGE_PULL_EVENT_EXAMPLES = {
  'usage_pull.settings_changed': { from: DEFAULT_USAGE_PULL_SETTINGS, to: { ...DEFAULT_USAGE_PULL_SETTINGS, metrics: { ...DEFAULT_USAGE_PULL_SETTINGS.metrics, lan: true } }, by: 'Pat' },
};
