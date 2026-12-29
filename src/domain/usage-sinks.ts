// Usage sinks (issue #3076 part 3, design.md "Usage pull, part 3"): a usage sink sends the answer of one usage stats or
// usage pull query, as JSON, NDJSON or CSV, to one of the user's webhook subscriptions, every so many minutes, signed with
// that subscription's secret. A pull sink keeps its watermark, so each send has only the events kept since the one before.
// Not in its quiet hours; a failed send is tried again `retries` times, each after a longer wait. An admin's, in the user's
// settings record `usageSinks`. The sink, its checks, its due times and its waits. Pure. Issue #3022 part 12: a sink may read
// the financials (`GET /api/usage/financials`), as JSON or CSV, as they stood at its due time — the scheduled summary —, and
// a sink may be due monthly.
import { financialsQuery } from './financials-query.ts';
import { inQuietHours, quietHoursProblem, type QuietHours } from './usage-alert-quiet.ts';
import { queryProblems, usagePullQuery, usageStatsQuery } from './usage-pull-query.ts';
import { USAGE_PULL_FORMATS, type UsagePullFormat } from './usage-pull-settings.ts';

export const USAGE_SINK_READS = ['stats', 'pull', 'financials'] as const;
export type UsageSinkRead = (typeof USAGE_SINK_READS)[number];

export const USAGE_SINK_BOUNDS = { everyMinutes: [5, 7 * 24 * 60], retries: [0, 10], query: 2000 } as const;
/** The most sinks a user keeps. */
export const USAGE_SINKS_MAX = 20;
/** The first wait before a failed send is tried again; each next one is twice as long, at most USAGE_SINK_RETRY_MAX_MS. */
export const USAGE_SINK_RETRY_BASE_MS = 30_000;
export const USAGE_SINK_RETRY_MAX_MS = 30 * 60_000;

export interface UsageSink {
  /** Lower case letters, digits and `-`. */
  name: string;
  /** Off: it sends nothing on its own; Send now still sends. */
  on: boolean;
  /** The name of the webhook subscription it sends to; its URL and its signing secret are the subscription's. */
  webhook: string;
  read: UsageSinkRead;
  /** The query of the read as a query string (`groupBy=model&grain=day`), as `GET /api/usage/stats`, `/api/usage/pull` or `/api/usage/financials` takes it, without `format`, `cursor` or `after`. */
  query: string;
  format: UsagePullFormat;
  /** It is due at each multiple of this many minutes since 1970-01-01 UTC: 60 each hour on the hour, 1440 each day at 00:00 UTC. */
  everyMinutes: number;
  /** Due at 00:00 UTC on the first of each month instead (issue #3022 part 12); `everyMinutes` is then not read. */
  monthly?: true;
  /** No send in these hours; the next due time after them sends. */
  quietHours?: QuietHours;
  /** How many times a failed send is tried again before the sink waits for its next due time. */
  retries: number;
}

export interface UsageSinkSettings { sinks: UsageSink[] }

/** A sink's last send, from its newest `usage_sink.sent` or `usage_sink.failed`. */
export interface UsageSinkLast { at: string; ok: boolean; due: string; rows?: number; status?: number; error?: string; watermark?: string; by?: string }
export interface UsageSinksView { sinks: (UsageSink & { last?: UsageSinkLast })[] }

/** The formats a financials sink sends: the financials read answers JSON or CSV. */
export const FINANCIALS_FORMATS = ['json', 'csv'] as const;

const NAME = /^[a-z0-9][a-z0-9-]{0,39}$/;
/** Query keys a sink may not name: its own `format`, and the page and watermark it keeps itself. */
const OWN_KEYS = ['format', 'cursor', 'after'] as const;

/** The query of a sink as the values its read parses. A `cost` metric of a sink kept before the stats had none is passed over. */
export function sinkQueryValues(query: string): Record<string, string> {
  const values: Record<string, string> = Object.fromEntries(new URLSearchParams(query));
  if (values.metrics === undefined) return values;
  const metrics = values.metrics.split(',').filter((m) => m.trim() !== 'cost').join(',');
  if (metrics) values.metrics = metrics; else delete values.metrics;
  return values;
}

/** What is wrong with a sink, or undefined. `webhooks`: the names of the user's webhook subscriptions. */
export function usageSinkProblem(s: UsageSink, webhooks: readonly string[]): string | undefined {
  if (!NAME.test(s.name)) return 'name: lower case letters, digits and -, 1 to 40, starting with a letter or a digit';
  if (!webhooks.includes(s.webhook)) return `webhook: no webhook subscription is named ${JSON.stringify(s.webhook)}`;
  if (s.query.length > USAGE_SINK_BOUNDS.query) return `query: at most ${USAGE_SINK_BOUNDS.query} characters`;
  const values = sinkQueryValues(s.query);
  const own = OWN_KEYS.find((k) => k in values);
  if (own) return `query: names ${own}, which the sink sets itself`;
  if (s.read === 'financials' && !(FINANCIALS_FORMATS as readonly string[]).includes(s.format)) return 'format: a financials sink sends json or csv';
  const parsed = (s.read === 'stats' ? usageStatsQuery : s.read === 'pull' ? usagePullQuery : financialsQuery).safeParse(values);
  if (!parsed.success) return `query: ${queryProblems(parsed.error)}`;
  return s.quietHours ? quietHoursProblem(s.quietHours) : undefined;
}

/** The due time of a sink now: the latest multiple of its interval since 1970-01-01 UTC, not after `now`. */
export const sinkDue = (everyMinutes: number, now: Date): string => {
  const ms = everyMinutes * 60_000;
  return new Date(Math.floor(now.getTime() / ms) * ms).toISOString();
};

/** The due time of a sink now: of its interval, or for a monthly sink 00:00 UTC on the first of this month. */
export const sinkDueOf = (s: Pick<UsageSink, 'everyMinutes' | 'monthly'>, now: Date): string =>
  (s.monthly ? `${now.toISOString().slice(0, 7)}-01T00:00:00.000Z` : sinkDue(s.everyMinutes, now));

/** The time a send for `due` reads the financials as at: the instant before its due time, so a daily sink of `range=day` reads the day that just ended. */
export const sinkAsAt = (due: string): Date => new Date(Date.parse(due) - 1);

/** The wait before try `attempt` (1 for the first try again). */
export const sinkRetryMs = (attempt: number): number => Math.min(USAGE_SINK_RETRY_BASE_MS * 2 ** (attempt - 1), USAGE_SINK_RETRY_MAX_MS);

/** Whether the sink is in its quiet hours at `at`. */
export const sinkQuiet = (s: UsageSink, at: Date): boolean => s.quietHours !== undefined && inQuietHours(s.quietHours, at.toISOString());

const isSink = (v: unknown): v is UsageSink => {
  const s = v as UsageSink;
  return typeof s === 'object' && s !== null && typeof s.name === 'string' && typeof s.on === 'boolean' && typeof s.webhook === 'string' && (USAGE_SINK_READS as readonly string[]).includes(s.read)
    && typeof s.query === 'string' && (USAGE_PULL_FORMATS as readonly string[]).includes(s.format) && Number.isInteger(s.everyMinutes) && Number.isInteger(s.retries) && (s.monthly === undefined || s.monthly === true);
};

/** A stored record: its sinks, each one not well formed left out. */
export const usageSinkSettingsOf = (stored: { sinks?: unknown } | undefined): UsageSinkSettings => ({ sinks: Array.isArray(stored?.sinks) ? stored.sinks.filter(isSink) : [] });
