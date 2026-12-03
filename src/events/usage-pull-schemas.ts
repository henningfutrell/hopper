// The usage pull's events (issue #3076, design.md "Usage pull"): an admin's change of the usage pull settings (part 2); an
// admin's change of a usage sink, and each send of a sink (part 3); an admin's mint or revoke of the metrics token (part 4);
// the usage OTLP export's logs requests and its failures (part 5); each collect of a usage collector and its failures (part 6).
// Part of EVENT_SCHEMAS (schemas.ts), with their docs (docs.ts) and examples (examples.ts).
import { z } from 'zod';
import { DEFAULT_USAGE_PULL_SETTINGS, USAGE_OTLP_SIGNALS, USAGE_PULL_FORMATS } from '../domain/usage-pull-settings.ts';
import { USAGE_GRAINS, USAGE_RANGES } from '../domain/usage-stats.ts';
import { USAGE_SINK_READS } from '../domain/usage-sinks.ts';

const strict = z.strictObject;
const settings = strict({
  defaultRange: z.enum(USAGE_RANGES), defaultGrain: z.enum(USAGE_GRAINS), defaultFormat: z.enum(USAGE_PULL_FORMATS),
  pageSize: z.number().int(), pageMax: z.number().int(), maxBuckets: z.number().int(), followSeconds: z.number().int(),
  // `tokenOnLoopback` came with part 4: a change kept before it has none.
  metrics: strict({ loopback: z.boolean(), lan: z.boolean(), range: z.enum(USAGE_RANGES), tokenOnLoopback: z.boolean().optional() }),
  // `otlp` came with part 5: a change kept before it has none.
  otlp: strict({ on: z.boolean(), url: z.string(), signals: z.array(z.enum(USAGE_OTLP_SIGNALS)), intervalSeconds: z.number().int(), batchSize: z.number().int() }).optional(),
  // `collectors` came with part 6: a change kept before it has none.
  collectors: strict({ on: z.array(z.string()), intervalSeconds: z.number().int(), lookbackDays: z.number().int() }).optional(),
});

const sink = strict({
  name: z.string(), on: z.boolean(), webhook: z.string(), read: z.enum(USAGE_SINK_READS), query: z.string(), format: z.enum(USAGE_PULL_FORMATS),
  // `monthly` came with issue #3022 part 12: a change kept before it has none.
  everyMinutes: z.number().int(), monthly: z.literal(true).optional(), quietHours: strict({ from: z.string(), to: z.string(), timeZone: z.string() }).optional(), retries: z.number().int(),
});
const send = { sink: z.string(), webhook: z.string(), read: z.enum(USAGE_SINK_READS), format: z.enum(USAGE_PULL_FORMATS), due: z.string(), by: z.string().optional(), status: z.number().int().optional() };

export const USAGE_PULL_EVENT_SCHEMAS = {
  'usage_pull.settings_changed': strict({ from: settings, to: settings, by: z.string() }),
  'usage_pull.metrics_token_minted': strict({ by: z.string(), replaced: z.boolean() }),
  'usage_pull.metrics_token_revoked': strict({ by: z.string() }),
  'usage_sink.changed': strict({ name: z.string(), from: sink.optional(), to: sink.optional(), by: z.string() }),
  'usage_sink.sent': strict({ ...send, rows: z.number().int(), watermark: z.string().optional(), more: z.boolean().optional() }),
  'usage_sink.failed': strict({ ...send, attempts: z.number().int(), error: z.string() }),
  'usage_otlp.exported': strict({ signal: z.literal('logs'), events: z.number().int(), watermark: z.string(), more: z.boolean(), status: z.number().int().optional() }),
  'usage_otlp.failed': strict({ signal: z.enum(USAGE_OTLP_SIGNALS), error: z.string(), status: z.number().int().optional() }),
  'usage_collector.collected': strict({ collector: z.string(), calls: z.number().int(), kept: z.number().int(), watermark: z.string(), more: z.boolean() }),
  'usage_collector.failed': strict({ collector: z.string(), error: z.string() }),
} as const;

export const USAGE_PULL_EVENT_DOCS = {
  'usage_pull.settings_changed': 'An admin changed the usage pull settings (issue #3076 part 2), from Settings → Usage pull or the API: the default range, grain or format of the usage stats and the usage pull, the page size or its cap, the most buckets, the follow interval, the usage metrics (on loopback, across the LAN, their range), or the usage OTLP export (part 5: on, its URL, signals, interval and batch size). Applies from the next read.',
  'usage_pull.metrics_token_minted': 'An admin minted the metrics token (issue #3076 part 4), from Settings → Usage pull or the API: a read-only token a scraper sends to read the usage metrics, across the LAN too, with no session. `replaced`: it replaced the token before, which no longer reads. Never the token or its hash.',
  'usage_pull.metrics_token_revoked': 'An admin revoked the metrics token (issue #3076 part 4): a scrape with it is refused from the next request.',
  'usage_sink.changed': 'An admin added, changed or removed a usage sink (issue #3076 part 3), from Settings → Usage pull or the API: `to` with no `from` is a new sink, `from` with no `to` a removed one. A usage sink sends the answer of one usage stats, usage pull or financials query (issue #3022 part 12, the scheduled summary) to a webhook subscription every so many minutes, or with `monthly` on the first of each month.',
  'usage_sink.sent': 'A usage sink sent the answer of its query to its webhook subscription (issue #3076 part 3), and the receiver answered 2xx: `rows`, the stats rows or the usage events sent; a pull sink\'s new `watermark`, and `more` when its page was full, so it sends the rest at its next look. `due`: the due time it is the send of; `by`: who pressed Send now. Never the answer itself.',
  'usage_sink.failed': 'A usage sink\'s send failed (issue #3076 part 3): the query was refused, the webhook subscription is gone or not active, or the receiver did not answer 2xx, after `attempts` tries. The sink waits for its next due time; a pull sink keeps its watermark, so the next send has these events too. `by`: who pressed Send now.',
  'usage_otlp.exported': 'The usage OTLP export sent usage events to its OTLP URL as log records (issue #3076 part 5), and the collector answered 2xx: `events`, how many; `watermark`, the last event sent, where the next request starts; `more`, the request was full and the rest goes next. A metrics export records no event: the send log has it. Never the events themselves.',
  'usage_collector.collected': 'A usage collector collected (issue #3076 part 6): the usage source instance `collector` answered `calls` model calls after its watermark, of which `kept` were new usage events (of no job, source `collector`); `watermark`, its new watermark, where its next collect starts; `more`, it has more now and collects again soon. Recorded when it answered a call or a new watermark. Never the calls themselves.',
  'usage_collector.failed': 'A collect of a usage collector failed (issue #3076 part 6): it threw, did not answer within the time, or its answer was not `{ calls, watermark }`. Recorded once, at the first failure after a collect that went through. It keeps its watermark and collects again at its next interval.',
  'usage_otlp.failed': 'A request of the usage OTLP export failed (issue #3076 part 5): the collector did not answer 2xx, did not answer, or the outbound guard held it. Recorded once, at the first failure of the signal after a request that went through. The export tries again at its next interval; the logs keep their watermark, so the next request has these events too.',
} as const;

export const USAGE_PULL_EVENT_EXAMPLES = {
  'usage_pull.settings_changed': { from: DEFAULT_USAGE_PULL_SETTINGS, to: { ...DEFAULT_USAGE_PULL_SETTINGS, metrics: { ...DEFAULT_USAGE_PULL_SETTINGS.metrics, lan: true } }, by: 'Pat' },
  'usage_pull.metrics_token_minted': { by: 'Pat', replaced: false },
  'usage_pull.metrics_token_revoked': { by: 'Pat' },
  'usage_sink.changed': { name: 'daily-models', to: { name: 'daily-models', on: true, webhook: 'warehouse', read: 'stats', query: 'range=day&groupBy=model', format: 'csv', everyMinutes: 1440, retries: 3 }, by: 'Pat' },
  'usage_sink.sent': { sink: 'events-sync', webhook: 'warehouse', read: 'pull', format: 'ndjson', due: '2026-12-03T10:00:00.000Z', status: 200, rows: 412, watermark: '91873', more: false },
  'usage_sink.failed': { sink: 'daily-models', webhook: 'warehouse', read: 'stats', format: 'csv', due: '2026-12-03T00:00:00.000Z', status: 503, attempts: 4, error: 'HTTP 503' },
  'usage_otlp.exported': { signal: 'logs', events: 1000, watermark: '91873', more: true, status: 200 },
  'usage_otlp.failed': { signal: 'metrics', error: 'HTTP 503', status: 503 },
  'usage_collector.collected': { collector: 'billing-export', calls: 120, kept: 118, watermark: '2026-12-03T10:00:00Z', more: false },
  'usage_collector.failed': { collector: 'billing-export', error: 'HTTP 503' },
};
