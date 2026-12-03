// The reads of the usage pull (issue #3076, design.md "Usage pull"): the usage stats of a user's usage events — by a time
// grain and the dimensions asked for, with the request stats and the cost by their price book — and the usage pull, the
// events in the order kept after a watermark; each as JSON, NDJSON or CSV. The routes (src/http/usage-stats.ts), the usage
// metrics and the usage sinks (part 3, ./usage-sinks.ts) read through them, so each answers the same numbers. Counts and
// identifiers only: no text of a prompt or an answer. Read only.
import { pricedEvent } from '../domain/usage-events.ts';
import { filtersOf, type UsagePullAsked, type UsageStatsAsked } from '../domain/usage-pull-query.ts';
import type { UsagePullFormat, UsagePullSettings } from '../domain/usage-pull-settings.ts';
import {
  bucketsOf, isJobDimension, JOB_DIMENSIONS, ndjson, NO_VALUE, USAGE_METRICS, usagePullCsv, usageRangeOf, usageStats, usageStatsCsv,
  type EventDimension, type JobDimensions, type PulledEvent, type UsageDimension, type UsageFilters, type UsageGrain, type UsageMetric, type UsagePullView, type UsageStat, type UsageStatsView,
} from '../domain/usage-stats.ts';
import type { UserStore } from '../domain/ports.ts';
import { attributionSettingsOf, jobAttribution } from './usage-attribution.ts';
import { EngineError } from './errors.ts';
import { pricingOfStore } from './usage-pricing.ts';

type Store = Pick<UserStore, 'jobs' | 'usageEvents' | 'settings' | 'dailyUsage'>;

/** Each job's dimensions, of the jobs with an event since `since` (all with none). */
function jobDimensions(store: Store, owner: string | undefined, since?: string): JobDimensions[] {
  const settings = attributionSettingsOf(store);
  return [...store.jobs.getMany(store.usageEvents.jobIds(since)).values()].map((j) => {
    const a = jobAttribution(settings, j, owner);
    return { jobId: j.id, user: a.user, project: a.project, ...(j.source?.repo ? { repository: j.source.repo } : {}) };
  });
}

/** The event filters, and the jobs the job filters keep (undefined: no job filter). */
function splitFilters(f: UsageFilters, jobs: () => JobDimensions[]): { events: Partial<Record<EventDimension, string[]>>; jobIds?: string[] } {
  const events = Object.fromEntries(Object.entries(f).filter(([d, v]) => v !== undefined && !isJobDimension(d as UsageDimension))) as Partial<Record<EventDimension, string[]>>;
  const asked = JOB_DIMENSIONS.filter((d) => f[d] !== undefined);
  if (asked.length === 0) return { events };
  return { events, jobIds: jobs().filter((j) => asked.every((d) => f[d]!.includes(j[d] ?? NO_VALUE))).map((j) => j.jobId) };
}

/** The page a read gets: its `limit`, else the settings' page size; refused above the settings' cap. */
function limitOf(asked: number | undefined, settings: UsagePullSettings): number {
  if (asked !== undefined && asked > settings.pageMax) throw new EngineError('invalid', `limit ${asked} is above the most a read may ask for, ${settings.pageMax} (Settings → Usage pull)`);
  return asked ?? settings.pageSize;
}

/** What a stats read sums: the range, grain, dimensions grouped by, filters and metrics. */
export interface StatsAsk { from: string; to: string; grain: UsageGrain | 'range'; groupBy: UsageDimension[]; metrics: UsageMetric[]; filters: UsageFilters }

/** The stats rows of a user: the store's sums folded, priced by their book. `grain: 'range'` sums the whole range as one bucket. */
export function statsRowsOf(t: { store: Store }, owner: string | undefined, ask: StatsAsk): UsageStat[] {
  const { store } = t;
  let jobs: JobDimensions[] | undefined;
  const allJobs = () => (jobs ??= jobDimensions(store, owner, ask.from));
  const split = splitFilters(ask.filters, allJobs);
  const { sums, prices } = store.usageEvents.stats({ from: ask.from, to: ask.to, grain: ask.grain, groupBy: ask.groupBy, filters: split.events, ...(split.jobIds ? { jobIds: split.jobIds } : {}),
    ...(ask.groupBy.some(isJobDimension) ? { jobs: allJobs() } : {}), cost: ask.metrics.includes('cost') });
  return usageStats(sums, prices, { groupBy: ask.groupBy, metrics: ask.metrics, pricing: pricingOfStore(store) });
}

/** A read's answer in its format: the JSON view, or the text of NDJSON or CSV with its content type and headers. */
export interface UsageAnswer<V> { format: UsagePullFormat; view: V; text: string; contentType: string; headers: Record<string, string> }

const TYPES: Record<UsagePullFormat, string> = { json: 'application/json; charset=utf-8', ndjson: 'application/x-ndjson; charset=utf-8', csv: 'text/csv; charset=utf-8' };

/** The usage stats a query asks for, of the page its cursor names. Refused: a bad range, too many buckets, a limit above the cap. */
export function usageStatsAnswer(store: Store, owner: string | undefined, q: UsageStatsAsked, now: Date, settings: UsagePullSettings): UsageAnswer<UsageStatsView> {
  const grain = q.grain ?? settings.defaultGrain, limit = limitOf(q.limit, settings), format = q.format ?? settings.defaultFormat;
  const range = usageRangeOf(q, now, settings.defaultRange);
  if (range.from >= range.to) throw new EngineError('invalid', 'from must be before to');
  if (bucketsOf(range, grain) > settings.maxBuckets) throw new EngineError('invalid', `the range holds more than ${settings.maxBuckets} buckets of ${grain}: take a larger grain or a shorter range`);
  const groupBy = [...new Set(q.groupBy ?? [])], metrics = USAGE_METRICS.filter((m) => !q.metrics || q.metrics.includes(m));
  const all = statsRowsOf({ store }, owner, { ...range, grain, groupBy, metrics, filters: filtersOf(q) });
  const at = Number(q.cursor ?? 0), rows = all.slice(at, at + limit);
  const view: UsageStatsView = { ...range, grain, groupBy, metrics, rows, ...(at + limit < all.length ? { next: String(at + limit) } : {}) };
  const text = format === 'csv' ? usageStatsCsv(view) : format === 'ndjson' ? ndjson(rows) : JSON.stringify(view);
  const headers: Record<string, string> = format === 'json' ? {} : { 'x-hopper-next': view.next ?? '', ...(format === 'csv' ? { 'content-disposition': `attachment; filename="usage-stats-${range.from.slice(0, 10)}.csv"` } : {}) };
  return { format, view, text, contentType: TYPES[format], headers };
}

/** The usage events kept after the query's watermark, at most its page. Refused: a limit above the cap. */
export function usagePullAnswer(store: Store, owner: string | undefined, q: UsagePullAsked, settings: UsagePullSettings): UsageAnswer<UsagePullView> {
  const attribution = attributionSettingsOf(store), limit = limitOf(q.limit, settings), format = q.format ?? settings.defaultFormat;
  const split = splitFilters(filtersOf(q), () => jobDimensions(store, owner, q.from));
  const events = store.usageEvents.pull({ after: Number(q.after), ...(q.from ? { from: q.from } : {}), ...(q.to ? { to: q.to } : {}), filters: split.events, ...(split.jobIds ? { jobIds: split.jobIds } : {}), limit });
  const book = pricingOfStore(store), jobs = store.jobs.getMany([...new Set(events.map((e) => e.jobId))]);
  const pulled = events.map((e): PulledEvent => {
    const j = jobs.get(e.jobId), a = j && jobAttribution(attribution, j, owner);
    return { ...pricedEvent(e, book), seq: e.seq, ...(j?.source?.repo ? { repository: j.source.repo } : {}), ...(a ? { user: a.user, project: a.project } : {}) };
  });
  const view: UsagePullView = { events: pulled, watermark: String(pulled.at(-1)?.seq ?? q.after), more: pulled.length === limit, followSeconds: settings.followSeconds };
  const text = format === 'csv' ? usagePullCsv(pulled) : format === 'ndjson' ? ndjson([...pulled, { watermark: view.watermark, more: view.more }]) : JSON.stringify(view);
  const headers: Record<string, string> = format === 'json' ? {} : { 'x-hopper-watermark': view.watermark, ...(format === 'csv' ? { 'x-hopper-more': String(view.more) } : {}) };
  return { format, view, text, contentType: TYPES[format], headers };
}
