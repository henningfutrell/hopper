// The queries of the usage stats and the usage pull (issue #3076, design.md "Usage pull"), as their routes take them and a
// usage sink keeps them (part 3): the range, the grain, the group-by, the filters and the metrics of a stats query; the
// watermark, range and filters of a pull. Parsed from a query string's values. Pure.
import { z } from 'zod';
import { HARNESS_NAME } from './usage-events.ts';
import { USAGE_PULL_BOUNDS, USAGE_PULL_FORMATS } from './usage-pull-settings.ts';
import { USAGE_DIMENSIONS, USAGE_GRAINS, USAGE_METRICS, USAGE_RANGES, type UsageDimension, type UsageFilters } from './usage-stats.ts';

const when = z.union([z.iso.date(), z.iso.datetime({ offset: true })]).transform((t) => new Date(t.length === 10 ? `${t}T00:00:00.000Z` : t).toISOString());
/** A comma list of values, each an identifier. */
const list = <O extends string>(item: z.ZodType<O, string>) => z.string().min(1).max(2000).transform((s) => s.split(',').map((v) => v.trim()).filter(Boolean)).pipe(z.array(item).min(1));
const value = z.string().min(1).max(200);
const filters = Object.fromEntries(USAGE_DIMENSIONS.map((d) => [d, list(d === 'harness' ? z.string().regex(HARNESS_NAME) : value).optional()])) as unknown as Record<UsageDimension, z.ZodOptional<z.ZodType<string[], string>>>;
/** The page asked for; the settings' cap is checked at the read. */
const limit = z.coerce.number().int().min(1).max(USAGE_PULL_BOUNDS.pageMax[1]).optional();
const format = z.enum(USAGE_PULL_FORMATS).optional();
const oneRange = (q: { range?: unknown; from?: unknown }) => q.range === undefined || q.from === undefined;
const ordered = (q: { from?: string; to?: string }) => q.from === undefined || q.to === undefined || q.from < q.to;

export const usageStatsQuery = z.object({
  range: z.enum(USAGE_RANGES).optional(), from: when.optional(), to: when.optional(), grain: z.enum(USAGE_GRAINS).optional(),
  groupBy: list(z.enum(USAGE_DIMENSIONS)).optional(), metrics: list(z.enum(USAGE_METRICS)).optional(), ...filters,
  format, limit, cursor: z.string().regex(/^\d+$/).optional(),
}).refine(oneRange, { message: 'give range or from, not both' }).refine(ordered, { message: 'from must be before to' });
export type UsageStatsAsked = z.output<typeof usageStatsQuery>;

export const usagePullQuery = z.object({
  after: z.string().regex(/^\d{1,18}$/).default('0'), from: when.optional(), to: when.optional(), ...filters,
  format, limit,
}).refine(ordered, { message: 'from must be before to' });
export type UsagePullAsked = z.output<typeof usagePullQuery>;

/** The filters a parsed query names. */
export const filtersOf = (q: Record<string, unknown>): UsageFilters => Object.fromEntries(USAGE_DIMENSIONS.flatMap((d) => (q[d] !== undefined ? [[d, q[d] as string[]]] : [])));

/** Each problem of a failed parse, one line each. */
export const queryProblems = (e: z.ZodError): string => e.issues.map((i) => (i.path.length ? `${i.path.join('.')}: ${i.message}` : i.message)).join('; ');
