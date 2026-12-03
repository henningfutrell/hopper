// The usage metrics (issue #3076 part 2, design.md "Usage pull"): the usage stats of one range as Prometheus text (exposition
// format 0.0.4), for a scraper. One series per group of the labels `harness`, `model`, `user`, `project` and `machine`; each
// metric is a gauge over the range up to the scrape (Settings → Usage pull, `metrics.range`), the same numbers
// `GET /api/usage/stats` answers for that range as one bucket grouped by those dimensions. Stable names: a name or a label
// is never renamed. Counts and identifiers only. Pure.
import type { UsageDimension, UsageStat } from './usage-stats.ts';

/** The dimensions the series are labelled by, in order. */
export const USAGE_METRIC_LABELS = ['harness', 'model', 'user', 'project', 'machine'] as const satisfies readonly UsageDimension[];

interface Family { name: string; help: string; values: (r: UsageStat) => [Record<string, string>, number | undefined][] }

const one = (v: number | undefined): [Record<string, string>, number | undefined][] => [[{}, v]];
const kinds = (o: Record<string, number | undefined>): [Record<string, string>, number | undefined][] => Object.entries(o).map(([kind, v]) => [{ kind }, v]);

/** Each metric, in the order printed. */
export const USAGE_METRIC_FAMILIES: readonly Family[] = [
  { name: 'hopper_usage_tokens', help: 'Tokens of the model calls in the range, by kind (input, output, cache_read, cache_write, reasoning, total).', values: (r) => kinds({
    input: r.tokens?.input, output: r.tokens?.output, cache_read: r.tokens?.cacheRead, cache_write: r.tokens?.cacheWrite, reasoning: r.tokens?.reasoning, total: r.tokens?.total }) },
  { name: 'hopper_usage_calls', help: 'Model calls in the range.', values: (r) => one(r.requests?.calls) },
  { name: 'hopper_usage_turns', help: 'Turns in the range.', values: (r) => one(r.requests?.turns) },
  { name: 'hopper_usage_jobs', help: 'Jobs with a model call in the range.', values: (r) => one(r.requests?.jobs) },
  { name: 'hopper_usage_timed_calls', help: 'Model calls in the range with a duration.', values: (r) => one(r.latency?.timedCalls) },
  { name: 'hopper_usage_latency_milliseconds', help: 'Latency percentiles of the timed calls in the range (quantile 0.5, 0.95, 0.99).', values: (r) => [
    [{ quantile: '0.5' }, r.latency?.p50Ms], [{ quantile: '0.95' }, r.latency?.p95Ms], [{ quantile: '0.99' }, r.latency?.p99Ms]] },
  { name: 'hopper_usage_latency_mean_milliseconds', help: 'Mean latency of the timed calls in the range.', values: (r) => one(r.latency?.meanMs) },
  { name: 'hopper_usage_errors', help: 'Model calls in the range that ended in an error.', values: (r) => one(r.errors?.errors) },
  { name: 'hopper_usage_error_ratio', help: 'Errors over calls in the range.', values: (r) => one(r.errors?.errorRate) },
  { name: 'hopper_usage_retried_calls', help: 'Model calls in the range that were retried.', values: (r) => one(r.errors?.retriedCalls) },
  { name: 'hopper_usage_retry_ratio', help: 'Retried calls over calls in the range.', values: (r) => one(r.errors?.retryRate) },
  { name: 'hopper_usage_retries', help: 'Retries of the model calls in the range.', values: (r) => one(r.errors?.retries) },
  { name: 'hopper_usage_cache_hit_ratio', help: 'Cache read over all prompt tokens (input, cache read and cache write) in the range.', values: (r) => one(r.cache?.cacheHitRate) },
  { name: 'hopper_usage_cache_write_ratio', help: 'Cache write over all prompt tokens in the range.', values: (r) => one(r.cache?.cacheWriteShare) },
  { name: 'hopper_usage_cost_usd', help: 'Cost of the model calls in the range by the price book, by kind (equivalent: the list-price equivalent; billed; subscription).', values: (r) => kinds({
    equivalent: r.cost?.equivalentUsd, billed: r.cost?.billedUsd, subscription: r.cost?.subscriptionUsd }) },
  { name: 'hopper_usage_unpriced_calls', help: 'Model calls in the range of a model with no price.', values: (r) => one(r.cost?.unpricedCalls) },
];

/** A label value as the format escapes it: backslash, double quote and line feed. */
const escape = (v: string): string => v.replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/\n/g, '\\n');
const labels = (l: Record<string, string>): string => `{${Object.entries(l).map(([k, v]) => `${k}="${escape(v)}"`).join(',')}}`;

/** The stats rows of one bucket, grouped by `USAGE_METRIC_LABELS`, as Prometheus text; `windowSeconds`, the range they sum. */
export function usageMetricsText(rows: readonly UsageStat[], windowSeconds: number): string {
  const out = ['# HELP hopper_usage_window_seconds The range the usage metrics sum, up to the scrape.', '# TYPE hopper_usage_window_seconds gauge', `hopper_usage_window_seconds ${windowSeconds}`];
  for (const f of USAGE_METRIC_FAMILIES) {
    out.push(`# HELP ${f.name} ${f.help}`, `# TYPE ${f.name} gauge`);
    for (const r of rows) {
      const group = Object.fromEntries(USAGE_METRIC_LABELS.map((d) => [d, r.group[d] ?? '']));
      for (const [extra, v] of f.values(r)) if (v !== undefined && Number.isFinite(v)) out.push(`${f.name}${labels({ ...group, ...extra })} ${v}`);
    }
  }
  return `${out.join('\n')}\n`;
}
