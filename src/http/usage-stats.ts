// Usage pull's reads (issue #3076, design.md "Usage pull"): GET /api/usage/stats, the usage stats of the request's user's
// usage events — by a time grain and the dimensions asked for, with the request stats and the cost by their price book —,
// and GET /api/usage/pull, the events themselves in the order kept, after a watermark, so a sync resumes where it stopped.
// JSON, NDJSON or CSV. Counts and identifiers only: no text of a prompt or an answer. Read only.
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { HARNESS_NAME, pricedEvent } from '../domain/usage-events.ts';
import {
  bucketsOf, isJobDimension, JOB_DIMENSIONS, ndjson, NO_VALUE, USAGE_DIMENSIONS, USAGE_GRAINS, USAGE_METRICS, USAGE_RANGES, usagePullCsv, usageRangeOf, usageStats, usageStatsCsv,
  type EventDimension, type JobDimensions, type PulledEvent, type UsageDimension, type UsageGrain, type UsageMetric, type UsagePullView, type UsageStat, type UsageStatsView,
} from '../domain/usage-stats.ts';
import type { Clock } from '../domain/ports.ts';
import { attributionSettingsOf, jobAttribution } from '../engine/usage-attribution.ts';
import { pricingOfStore } from '../engine/usage-pricing.ts';
import { HttpError, parseWith } from './errors.ts';
import type { Operation } from './openapi-operation.ts';
import type { TenantParts } from './tenants.ts';
import { ownerOf } from './ui/usage-attribution.ts';
import { usagePullSettingsView } from './ui/usage-pull-settings.ts';
import { DEFAULT_USAGE_PULL_SETTINGS, USAGE_PULL_BOUNDS, USAGE_PULL_FORMATS, type UsagePullSettings } from '../domain/usage-pull-settings.ts';

const when = z.union([z.iso.date(), z.iso.datetime({ offset: true })]).transform((t) => new Date(t.length === 10 ? `${t}T00:00:00.000Z` : t).toISOString());
/** A comma list of values, each an identifier. */
const list = <O extends string>(item: z.ZodType<O, string>) => z.string().min(1).max(2000).transform((s) => s.split(',').map((v) => v.trim()).filter(Boolean)).pipe(z.array(item).min(1));
const value = z.string().min(1).max(200);
const filters = Object.fromEntries(USAGE_DIMENSIONS.map((d) => [d, list(d === 'harness' ? z.string().regex(HARNESS_NAME) : value).optional()])) as unknown as Record<UsageDimension, z.ZodOptional<z.ZodType<string[], string>>>;
/** The page asked for; the settings' cap is checked at the read (`limitOf`). */
const limit = z.coerce.number().int().min(1).max(USAGE_PULL_BOUNDS.pageMax[1]).optional();
const format = z.enum(USAGE_PULL_FORMATS).optional();
const oneRange = (q: { range?: unknown; from?: unknown }) => q.range === undefined || q.from === undefined;
const ordered = (q: { from?: string; to?: string }) => q.from === undefined || q.to === undefined || q.from < q.to;

export const usageStatsQuery = z.object({
  range: z.enum(USAGE_RANGES).optional(), from: when.optional(), to: when.optional(), grain: z.enum(USAGE_GRAINS).optional(),
  groupBy: list(z.enum(USAGE_DIMENSIONS)).optional(), metrics: list(z.enum(USAGE_METRICS)).optional(), ...filters,
  format, limit, cursor: z.string().regex(/^\d+$/).optional(),
}).refine(oneRange, { message: 'give range or from, not both' }).refine(ordered, { message: 'from must be before to' });

export const usagePullQuery = z.object({
  after: z.string().regex(/^\d{1,18}$/).default('0'), from: when.optional(), to: when.optional(), ...filters,
  format, limit,
}).refine(ordered, { message: 'from must be before to' });

const FILTERS = 'Filters, each a comma list of values (any one of them matches): `user`, `project` (the job\'s attributed project, issue #3021), `repository` (`owner/name`), `job`, `machine`, `harness`, `model`, `provider`, `account`, `status` (`ok`, `error`).';
export const USAGE_STATS_OPERATIONS: Operation[] = [
  { method: 'get', path: '/api/usage/stats', tag: 'Machines and usage', summary: 'The usage stats: token counts, request stats and cost of the usage events, by time grain and the dimensions asked for', description: `The request's user's usage events (issue #3019) summed (issue #3076). Range: \`range\` (\`hour\`, \`day\`, \`week\`, \`month\`: the last 1 hour, 24 hours, 7 days or 30 days up to now; default \`week\`), or \`from\` and \`to\` (a date or a time; \`to\` not in it, default now). \`grain\`: \`minute\`, \`hour\`, \`day\` (default), \`week\` (from Monday) or \`month\`, UTC; each row is one bucket, its start in \`bucket\`; a range of more than ${DEFAULT_USAGE_PULL_SETTINGS.maxBuckets} (Settings → Usage pull) buckets is refused. \`groupBy\`: a comma list of \`user\`, \`project\`, \`repository\`, \`job\`, \`machine\`, \`harness\`, \`model\`, \`provider\`, \`account\`, \`status\`; a row's \`group\` names its value of each, \`${NO_VALUE}\` for none. ${FILTERS} \`metrics\`: a comma list of the sets to answer, all by default: \`tokens\` (\`input\`, \`output\`, \`cacheRead\`, \`cacheWrite\`, \`reasoning\`, \`total\`), \`requests\` (\`calls\`, \`turns\`, \`jobs\`), \`latency\` (over the calls with a duration: \`timedCalls\`, \`meanMs\`, \`p50Ms\`, \`p95Ms\`, \`p99Ms\`), \`errors\` (\`errors\`, \`errorRate\`, \`retriedCalls\`, \`retryRate\` — the share of calls retried —, \`retries\`), \`cache\` (\`cacheHitRate\`: cache read over all prompt tokens, input plus cache read plus cache write; \`cacheWriteShare\`: cache write over the same), \`cost\` (\`equivalentUsd\`, the list-price equivalent by the user's price book at the day of each call, unrounded; \`billedUsd\`, its part on accounts that are not on a subscription; \`subscriptionUsd\`, the rest; \`unpricedCalls\`, the calls of a model with no price). Rows by bucket, then group; paged: \`limit\` (default ${DEFAULT_USAGE_PULL_SETTINGS.pageSize}, at most ${DEFAULT_USAGE_PULL_SETTINGS.pageMax}; both Settings → Usage pull; 400 above the cap), \`next\` the \`cursor\` of the next page. \`format\`: \`json\` (default), \`ndjson\` (one row per line), \`csv\` (\`text/csv\`, a header line first). Counts and identifiers only: never the text of a prompt or an answer. 400: a bad query.`, query: usageStatsQuery, returns: '`UsageStatsView` `{ from, to, grain, groupBy, metrics, rows: UsageStat[], next?: string }`, or NDJSON, or CSV', errors: [400] },
  { method: 'get', path: '/api/usage/pull', tag: 'Machines and usage', summary: 'The usage pull: the usage events in the order kept, after a watermark', description: `The request's user's usage events (issue #3019) in the order the hopper kept them (issue #3076), for a sync: \`after\`, the watermark — the \`watermark\` the pull before answered (default 0, from the first) —; the events kept after it, at most \`limit\` (default ${DEFAULT_USAGE_PULL_SETTINGS.pageSize}, at most ${DEFAULT_USAGE_PULL_SETTINGS.pageMax}; both Settings → Usage pull; 400 above the cap). \`watermark\`: the \`seq\` of the last event answered, else the \`after\` given; \`more\`: the page was full, so pull again at once. \`followSeconds\`: how often a sync that follows pulls again (Settings → Usage pull). The watermark is kept in the database, so it holds across a restart; an event read late (a session log read at a checkpoint) comes after the ones kept before it, whatever its time. \`from\`, \`to\`: only events whose time is in it. ${FILTERS} Each event as \`GET /api/usage/events\` gives it (its \`costUsd\` priced again by the user's price book), with \`seq\`, \`repository\`, \`user\` and \`project\`. \`format\`: \`json\` (default), \`ndjson\` (one event per line, then a last line \`{ watermark, more }\`), \`csv\` (\`text/csv\`, a header line first; the watermark in the header \`x-hopper-watermark\`, \`more\` in \`x-hopper-more\`). Counts and identifiers only: never the text of a prompt or an answer. 400: a bad query.`, query: usagePullQuery, returns: '`UsagePullView` `{ events: PulledEvent[], watermark: string, more: boolean, followSeconds: number }`, or NDJSON, or CSV', errors: [400] },
];

type Filters = Partial<Record<UsageDimension, string[]>>;

/** Each job's dimensions, of the jobs with an event since `since` (all with none). */
function jobDimensions(store: TenantParts['store'], owner: string | undefined, since?: string): JobDimensions[] {
  const settings = attributionSettingsOf(store);
  return [...store.jobs.getMany(store.usageEvents.jobIds(since)).values()].map((j) => {
    const a = jobAttribution(settings, j, owner);
    return { jobId: j.id, user: a.user, project: a.project, ...(j.source?.repo ? { repository: j.source.repo } : {}) };
  });
}

/** The event filters, and the jobs the job filters keep (undefined: no job filter). */
function splitFilters(f: Filters, jobs: () => JobDimensions[]): { events: Partial<Record<EventDimension, string[]>>; jobIds?: string[] } {
  const events = Object.fromEntries(Object.entries(f).filter(([d, v]) => v !== undefined && !isJobDimension(d as UsageDimension))) as Partial<Record<EventDimension, string[]>>;
  const asked = JOB_DIMENSIONS.filter((d) => f[d] !== undefined);
  if (asked.length === 0) return { events };
  return { events, jobIds: jobs().filter((j) => asked.every((d) => f[d]!.includes(j[d] ?? NO_VALUE))).map((j) => j.jobId) };
}

const filtersOf = (q: Record<string, unknown>): Filters => Object.fromEntries(USAGE_DIMENSIONS.flatMap((d) => (q[d] !== undefined ? [[d, q[d] as string[]]] : [])));

/** The page a read gets: its `limit`, else the settings' page size; 400 above the settings' cap. */
function limitOf(asked: number | undefined, settings: UsagePullSettings): number {
  if (asked !== undefined && asked > settings.pageMax) throw new HttpError(400, `limit ${asked} is above the most a read may ask for, ${settings.pageMax} (Settings → Usage pull)`);
  return asked ?? settings.pageSize;
}

/** What a stats read sums: the range, grain, dimensions grouped by, filters and metrics. */
export interface StatsAsk { from: string; to: string; grain: UsageGrain | 'range'; groupBy: UsageDimension[]; metrics: UsageMetric[]; filters: Filters }

/** The stats rows of the request's user: the store's sums folded, priced by their book. `grain: 'range'` sums the whole range as one bucket. */
export function statsRowsOf(t: TenantParts, owner: string | undefined, ask: StatsAsk): UsageStat[] {
  const { store } = t;
  let jobs: JobDimensions[] | undefined;
  const allJobs = () => (jobs ??= jobDimensions(store, owner, ask.from));
  const split = splitFilters(ask.filters, allJobs);
  const { sums, prices } = store.usageEvents.stats({ from: ask.from, to: ask.to, grain: ask.grain, groupBy: ask.groupBy, filters: split.events, ...(split.jobIds ? { jobIds: split.jobIds } : {}),
    ...(ask.groupBy.some(isJobDimension) ? { jobs: allJobs() } : {}), cost: ask.metrics.includes('cost') });
  return usageStats(sums, prices, { groupBy: ask.groupBy, metrics: ask.metrics, pricing: pricingOfStore(store) });
}

export function usageStatsRoutes(app: FastifyInstance, o: { tenant: (req: FastifyRequest) => TenantParts; clock: Clock }): void {
  app.get('/api/usage/stats', async (req, reply) => {
    const q = parseWith(usageStatsQuery, req.query);
    const t = o.tenant(req), settings = usagePullSettingsView(t), grain = q.grain ?? settings.defaultGrain, limit = limitOf(q.limit, settings), format = q.format ?? settings.defaultFormat;
    const range = usageRangeOf(q, o.clock.now(), settings.defaultRange);
    if (range.from >= range.to) throw new HttpError(400, 'from must be before to');
    if (bucketsOf(range, grain) > settings.maxBuckets) throw new HttpError(400, `the range holds more than ${settings.maxBuckets} buckets of ${grain}: take a larger grain or a shorter range`);
    const groupBy = [...new Set(q.groupBy ?? [])], metrics = USAGE_METRICS.filter((m) => !q.metrics || q.metrics.includes(m));
    const all = statsRowsOf(t, ownerOf(req), { ...range, grain, groupBy, metrics, filters: filtersOf(q) });
    const at = Number(q.cursor ?? 0), rows = all.slice(at, at + limit);
    const view: UsageStatsView = { ...range, grain, groupBy, metrics, rows, ...(at + limit < all.length ? { next: String(at + limit) } : {}) };
    if (format === 'csv') return reply.type('text/csv; charset=utf-8').header('content-disposition', `attachment; filename="usage-stats-${range.from.slice(0, 10)}.csv"`).header('x-hopper-next', view.next ?? '').send(usageStatsCsv(view));
    if (format === 'ndjson') return reply.type('application/x-ndjson; charset=utf-8').header('x-hopper-next', view.next ?? '').send(ndjson(rows));
    return view;
  });

  app.get('/api/usage/pull', async (req, reply) => {
    const q = parseWith(usagePullQuery, req.query);
    const t = o.tenant(req), { store } = t, owner = ownerOf(req), settings = usagePullSettingsView(t), attribution = attributionSettingsOf(store);
    const limit = limitOf(q.limit, settings), format = q.format ?? settings.defaultFormat;
    const split = splitFilters(filtersOf(q), () => jobDimensions(store, owner, q.from));
    const events = store.usageEvents.pull({ after: Number(q.after), ...(q.from ? { from: q.from } : {}), ...(q.to ? { to: q.to } : {}), filters: split.events, ...(split.jobIds ? { jobIds: split.jobIds } : {}), limit });
    const book = pricingOfStore(store), jobs = store.jobs.getMany([...new Set(events.map((e) => e.jobId))]);
    const pulled = events.map((e): PulledEvent => {
      const j = jobs.get(e.jobId), a = j && jobAttribution(attribution, j, owner);
      return { ...pricedEvent(e, book), seq: e.seq, ...(j?.source?.repo ? { repository: j.source.repo } : {}), ...(a ? { user: a.user, project: a.project } : {}) };
    });
    const view: UsagePullView = { events: pulled, watermark: String(pulled.at(-1)?.seq ?? q.after), more: pulled.length === limit, followSeconds: settings.followSeconds };
    if (format === 'csv') return reply.type('text/csv; charset=utf-8').header('x-hopper-watermark', view.watermark).header('x-hopper-more', String(view.more)).send(usagePullCsv(pulled));
    if (format === 'ndjson') return reply.type('application/x-ndjson; charset=utf-8').header('x-hopper-watermark', view.watermark).send(ndjson([...pulled, { watermark: view.watermark, more: view.more }]));
    return view;
  });
}
