// Usage pull (issue #3076, design.md "Usage pull"): one general way to read the usage events out — the usage stats (aggregates
// and request stats over a range, by a time grain and the dimensions a caller groups by) and the usage pull (the events in
// the order the hopper kept them, after a watermark). The query's terms, the fold of the store's sums into stats rows with
// their cost by the user's price book, and the CSV and NDJSON of both. Counts and identifiers only: no text of a prompt or an
// answer is in an event, so none is in a row. Pure.
import { isBilled, type Pricing } from './price-book.ts';
import { callCostUsd, type UsageEvent } from './usage-events.ts';

/** What a caller filters and groups by. `user`, `project` and `repository` are the job's (its attribution); the rest are the event's own. */
export const USAGE_DIMENSIONS = ['user', 'project', 'repository', 'job', 'machine', 'harness', 'model', 'provider', 'account', 'status'] as const;
export type UsageDimension = (typeof USAGE_DIMENSIONS)[number];
export const JOB_DIMENSIONS = ['user', 'project', 'repository'] as const;
export type JobDimension = (typeof JOB_DIMENSIONS)[number];
export type EventDimension = Exclude<UsageDimension, JobDimension>;
export const isJobDimension = (d: UsageDimension): d is JobDimension => (JOB_DIMENSIONS as readonly string[]).includes(d);

/** The column of each event dimension. */
export const EVENT_DIMENSION_COLUMNS: Readonly<Record<EventDimension, string>> = { job: 'job_id', machine: 'machine_id', harness: 'harness', model: 'model', provider: 'provider', account: 'account', status: 'status' };

/** The time grains of the stats: each row is one bucket of the grain (UTC; a week starts on Monday). */
export const USAGE_GRAINS = ['minute', 'hour', 'day', 'week', 'month'] as const;
export type UsageGrain = (typeof USAGE_GRAINS)[number];

/** The named ranges: the last hour, 24 hours, 7 days or 30 days up to now. */
export const USAGE_RANGES = ['hour', 'day', 'week', 'month'] as const;
export type UsageRange = (typeof USAGE_RANGES)[number];
const RANGE_MS: Readonly<Record<UsageRange, number>> = { hour: 3_600_000, day: 86_400_000, week: 7 * 86_400_000, month: 30 * 86_400_000 };
const GRAIN_MS: Readonly<Record<UsageGrain, number>> = { minute: 60_000, hour: 3_600_000, day: 86_400_000, week: 7 * 86_400_000, month: 28 * 86_400_000 };

/** The metric sets a caller chooses; all of them by default. */
export const USAGE_METRICS = ['tokens', 'requests', 'latency', 'errors', 'cache', 'cost'] as const;
export type UsageMetric = (typeof USAGE_METRICS)[number];

/** The group a row has no value of: an event with no machine, account, provider or status, or a job no longer kept. */
export const NO_VALUE = '(none)';

/** A range as times: `from` (in it) to `to` (not in it); a named range ends now; with neither, `defaultRange` (Settings → Usage pull). */
export function usageRangeOf(q: { range?: UsageRange; from?: string; to?: string }, now: Date, defaultRange: UsageRange): { from: string; to: string } {
  const to = q.to ?? now.toISOString();
  const from = q.from ?? new Date(Date.parse(to) - RANGE_MS[q.range ?? defaultRange]).toISOString();
  return { from, to };
}

/** How many buckets of `grain` the range holds, about: a query of more is refused. */
export const bucketsOf = (r: { from: string; to: string }, grain: UsageGrain): number => Math.ceil((Date.parse(r.to) - Date.parse(r.from)) / GRAIN_MS[grain]);

/** A filter of the events: per dimension, the values it keeps (any one of them). */
export type UsageFilters = Partial<Record<UsageDimension, string[]>>;

/** A job's attribution as the reads group by it. */
export interface JobDimensions { jobId: string; user: string; project: string; repository?: string }

/**
 * What the store reads for a stats query: the event filters, the jobs the job filters keep, and each job's dimensions when a
 * job dimension is grouped by. `grain: 'range'`: the whole range is one bucket, `from` (the usage metrics).
 */
export interface UsageStatsQuery {
  from: string; to: string; grain: UsageGrain | 'range'; groupBy: readonly UsageDimension[]; filters: Partial<Record<EventDimension, string[]>>;
  jobIds?: readonly string[]; jobs?: readonly JobDimensions[]; cost: boolean;
}

/** The token sums of a group. */
export interface TokenSums { input: number; output: number; cacheRead: number; cacheWrite: number; reasoning: number }

/** One group of one bucket, as the store sums it. `keys`: the value of each grouped dimension, null for none. */
export interface UsageStatsSums extends TokenSums {
  bucket: string; keys: Partial<Record<UsageDimension, string | null>>; calls: number; jobs: number; turns: number;
  errors: number; retried: number; retries: number; timed: number; meanMs?: number; p50Ms?: number; p95Ms?: number; p99Ms?: number;
}

/** The sums of a group that one price reads: its model, the day of its calls, their speed, service tier and account. */
export interface UsagePriceSums extends TokenSums {
  bucket: string; keys: Partial<Record<UsageDimension, string | null>>; model: string; day: string; speed?: string; serviceTier?: string; account?: string; cacheWrite1h: number; calls: number;
}

/** One row of the usage stats: its bucket, its group, and the metrics asked for. */
export interface UsageStat {
  bucket: string; group: Partial<Record<UsageDimension, string>>;
  tokens?: TokenSums & { total: number };
  requests?: { calls: number; turns: number; jobs: number };
  latency?: { timedCalls: number; meanMs?: number; p50Ms?: number; p95Ms?: number; p99Ms?: number };
  errors?: { errors: number; errorRate: number; retriedCalls: number; retryRate: number; retries: number };
  cache?: { cacheHitRate?: number; cacheWriteShare?: number };
  cost?: { equivalentUsd: number; billedUsd: number; subscriptionUsd: number; unpricedCalls: number };
}

/** `GET /api/usage/stats`. */
export interface UsageStatsView { from: string; to: string; grain: UsageGrain; groupBy: UsageDimension[]; metrics: UsageMetric[]; rows: UsageStat[]; next?: string }

/** A pulled event: the event priced by the user's book, its place in the order kept (`seq`), and its job's attribution. */
export type PulledEvent = UsageEvent & { seq: number; repository?: string; user?: string; project?: string };

/** `GET /api/usage/pull`. `watermark`: the `after` of the next pull; `more`: the page was full; `followSeconds`: how often a sync that follows pulls again. */
export interface UsagePullView { events: PulledEvent[]; watermark: string; more: boolean; followSeconds: number }

/** What the store reads for a pull: events kept after `after`, in the order kept. */
export interface UsagePullQuery { after: number; from?: string; to?: string; filters: Partial<Record<EventDimension, string[]>>; jobIds?: readonly string[]; limit: number }

const keyOf = (bucket: string, keys: UsageStatsSums['keys'], groupBy: readonly UsageDimension[]): string => [bucket, ...groupBy.map((d) => keys[d] ?? '')].join('\n');
const ratio = (a: number, b: number): number | undefined => (b > 0 ? a / b : undefined);

/** The stats rows: the store's sums of each group, its cost from the price sums by `pricing`, the metrics asked for; by bucket, then group. */
export function usageStats(sums: readonly UsageStatsSums[], prices: readonly UsagePriceSums[], o: { groupBy: readonly UsageDimension[]; metrics: readonly UsageMetric[]; pricing: Pricing }): UsageStat[] {
  const costs = new Map<string, NonNullable<UsageStat['cost']>>();
  for (const p of prices) {
    const k = keyOf(p.bucket, p.keys, o.groupBy), c = costs.get(k) ?? { equivalentUsd: 0, billedUsd: 0, subscriptionUsd: 0, unpricedCalls: 0 };
    const usd = callCostUsd(p.model, { ...p, ...(p.speed ? { speed: p.speed } : {}), ...(p.serviceTier ? { serviceTier: p.serviceTier } : {}) }, o.pricing, `${p.day}T12:00:00.000Z`);
    if (usd === undefined) c.unpricedCalls += p.calls;
    else if (isBilled(o.pricing.modeOf(p.account))) c.billedUsd += usd;
    else c.subscriptionUsd += usd;
    c.equivalentUsd = c.billedUsd + c.subscriptionUsd;
    costs.set(k, c);
  }
  const want = new Set(o.metrics);
  const rows = sums.map((s): UsageStat => {
    const group = Object.fromEntries(o.groupBy.map((d) => [d, s.keys[d] ?? NO_VALUE])) as UsageStat['group'];
    const prompt = s.input + s.cacheRead + s.cacheWrite;
    const opt = (k: 'meanMs' | 'p50Ms' | 'p95Ms' | 'p99Ms') => (s[k] !== undefined ? { [k]: s[k] } : {});
    const hit = ratio(s.cacheRead, prompt), write = ratio(s.cacheWrite, prompt);
    return {
      bucket: s.bucket, group,
      ...(want.has('tokens') ? { tokens: { input: s.input, output: s.output, cacheRead: s.cacheRead, cacheWrite: s.cacheWrite, reasoning: s.reasoning, total: prompt + s.output } } : {}),
      ...(want.has('requests') ? { requests: { calls: s.calls, turns: s.turns, jobs: s.jobs } } : {}),
      ...(want.has('latency') ? { latency: { timedCalls: s.timed, ...opt('meanMs'), ...opt('p50Ms'), ...opt('p95Ms'), ...opt('p99Ms') } } : {}),
      ...(want.has('errors') ? { errors: { errors: s.errors, errorRate: ratio(s.errors, s.calls) ?? 0, retriedCalls: s.retried, retryRate: ratio(s.retried, s.calls) ?? 0, retries: s.retries } } : {}),
      ...(want.has('cache') ? { cache: { ...(hit !== undefined ? { cacheHitRate: hit } : {}), ...(write !== undefined ? { cacheWriteShare: write } : {}) } } : {}),
      ...(want.has('cost') ? { cost: costs.get(keyOf(s.bucket, s.keys, o.groupBy)) ?? { equivalentUsd: 0, billedUsd: 0, subscriptionUsd: 0, unpricedCalls: 0 } } : {}),
    };
  });
  return rows.sort((a, b) => keyOf(a.bucket, a.group, o.groupBy).localeCompare(keyOf(b.bucket, b.group, o.groupBy)));
}

/** A CSV field: quoted when it holds a comma, a quote or a line break. */
const field = (v: unknown): string => {
  const s = v === undefined || v === null ? '' : String(v);
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};
const csv = (header: readonly string[], rows: readonly unknown[][]): string => [header, ...rows].map((r) => r.map(field).join(',')).join('\n') + '\n';

/** Each metric set's columns in the CSV, in order. */
const METRIC_COLUMNS: Readonly<Record<UsageMetric, readonly string[]>> = {
  tokens: ['input', 'output', 'cacheRead', 'cacheWrite', 'reasoning', 'total'], requests: ['calls', 'turns', 'jobs'],
  latency: ['timedCalls', 'meanMs', 'p50Ms', 'p95Ms', 'p99Ms'], errors: ['errors', 'errorRate', 'retriedCalls', 'retryRate', 'retries'],
  cache: ['cacheHitRate', 'cacheWriteShare'], cost: ['equivalentUsd', 'billedUsd', 'subscriptionUsd', 'unpricedCalls'],
};

/** The stats as cells: a header, then one line per row — its bucket, its group, then the metrics asked for. */
export function usageStatsCells(v: Pick<UsageStatsView, 'groupBy' | 'metrics' | 'rows'>): { header: string[]; rows: unknown[][] } {
  const metrics = USAGE_METRICS.filter((m) => v.metrics.includes(m));
  const header = ['bucket', ...v.groupBy, ...metrics.flatMap((m) => METRIC_COLUMNS[m])];
  return { header, rows: v.rows.map((r) => [r.bucket, ...v.groupBy.map((d) => r.group[d]), ...metrics.flatMap((m) => METRIC_COLUMNS[m].map((c) => (r[m] as Record<string, unknown> | undefined)?.[c]))]) };
}

/** The stats as CSV, a header line first. */
export const usageStatsCsv = (v: Pick<UsageStatsView, 'groupBy' | 'metrics' | 'rows'>): string => { const c = usageStatsCells(v); return csv(c.header, c.rows); };

/** The columns of a pulled event in the CSV, in order: every field an event may have. */
export const PULL_COLUMNS = ['seq', 'at', 'readAt', 'jobId', 'session', 'turn', 'id', 'harness', 'source', 'provider', 'requestedModel', 'model', 'effort', 'speed', 'serviceTier', 'machineId', 'account',
  'repository', 'user', 'project', 'input', 'output', 'cacheRead', 'cacheWrite', 'cacheWrite1h', 'reasoning', 'durationMs', 'status', 'retries', 'toolCalls', 'costUsd'] as const;

/** The pulled events as CSV, a header line first. */
export const usagePullCsv = (events: readonly PulledEvent[]): string => csv(PULL_COLUMNS, events.map((e) => PULL_COLUMNS.map((c) => (e as unknown as Record<string, unknown>)[c])));

/** One JSON document per line. */
export const ndjson = (items: readonly unknown[]): string => items.map((i) => `${JSON.stringify(i)}\n`).join('');
