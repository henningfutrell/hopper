// The usage metrics (issue #3076 part 2, design.md "Usage pull"): GET /api/usage/metrics, the request's user's usage stats of
// the range Settings → Usage pull names (`metrics.range`, default the last 24 hours) as Prometheus text, for a scraper. On by
// default on loopback only: across the LAN or the public URL it answers only when an admin turned `metrics.lan` on, and there
// it still needs a UI session or an API token, as every /api/ read (an API token's scope `usage:read` covers it), or the metrics
// token (part 4, metrics-token-door.ts), which a scraper keeps and which reads this route only. With `metrics.tokenOnLoopback`
// on, loopback needs one of them too. Separate from
// the hopper's own telemetry (design.md "Telemetry"). Counts and identifiers only. Read only.
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { USAGE_METRIC_LABELS, usageMetricsText } from '../domain/usage-metrics.ts';
import { USAGE_METRICS, usageRangeOf } from '../domain/usage-stats.ts';
import type { Clock } from '../domain/ports.ts';
import { HttpError } from './errors.ts';
import type { Operation } from './openapi-operation.ts';
import { classifyRequest, peerList, type Lan } from './reach.ts';
import { signedInOf, viaMetricsToken, type TenantParts } from './tenants.ts';
import { ownerOf } from './ui/usage-attribution.ts';
import { usagePullSettingsView } from './ui/usage-pull-settings.ts';
import { statsRowsOf } from './usage-stats.ts';

export const USAGE_METRICS_OPERATIONS: Operation[] = [
  { method: 'get', path: '/api/usage/metrics', tag: 'Machines and usage', summary: 'The usage metrics: the usage stats as Prometheus text, for a scraper', description: `Issue #3076 part 2. The request's user's usage stats (as \`GET /api/usage/stats\`) of the range Settings → Usage pull names (\`metrics.range\`, default \`day\`: the last 24 hours up to the scrape), as one bucket grouped by ${USAGE_METRIC_LABELS.map((l) => `\`${l}\``).join(', ')}, in the Prometheus text format (\`text/plain; version=0.0.4\`). Each metric is a gauge over that range, one series per group, labelled by those dimensions (\`(none)\` for no value): \`hopper_usage_tokens\` (label \`kind\`: \`input\`, \`output\`, \`cache_read\`, \`cache_write\`, \`reasoning\`, \`total\`), \`hopper_usage_calls\`, \`hopper_usage_turns\`, \`hopper_usage_jobs\`, \`hopper_usage_timed_calls\`, \`hopper_usage_latency_milliseconds\` (label \`quantile\`: 0.5, 0.95, 0.99), \`hopper_usage_latency_mean_milliseconds\`, \`hopper_usage_errors\`, \`hopper_usage_error_ratio\`, \`hopper_usage_retried_calls\`, \`hopper_usage_retry_ratio\`, \`hopper_usage_retries\`, \`hopper_usage_cache_hit_ratio\`, \`hopper_usage_cache_write_ratio\`, \`hopper_usage_cost_usd\` (label \`kind\`: \`equivalent\`, \`billed\`, \`subscription\`), \`hopper_usage_unpriced_calls\`, and \`hopper_usage_window_seconds\`, the range. Names and labels are stable. On loopback while \`metrics.loopback\` is on (the default); across the LAN or the public URL only while \`metrics.lan\` is on (default off), and there with a UI session, an API token or the **metrics token** (part 4: \`Authorization: Bearer hopper_mt_…\`, minted at \`POST /ui/api/usage-pull-settings/metrics-token\`; it reads this route only and does not expire). With \`metrics.tokenOnLoopback\` on (default off), loopback needs one of those too (401). Separate from the hopper's own telemetry. Counts and identifiers only: never the text of a prompt or an answer. 404: the usage metrics are off where the request came from.`, returns: 'Prometheus text', errors: [401, 404] },
];

export function usageMetricsRoutes(app: FastifyInstance, o: { tenant: (req: FastifyRequest) => TenantParts; clock: Clock; port: () => number; lan: Lan }): void {
  const peers = peerList(o.lan.peers);
  app.get('/api/usage/metrics', async (req, reply) => {
    const t = o.tenant(req), settings = usagePullSettingsView(t);
    const r = classifyRequest({ host: req.headers.host, peer: req.socket.remoteAddress }, o.port(), o.lan, peers);
    const local = 'reach' in r && r.reach === 'local';
    if (local ? !settings.metrics.loopback : !settings.metrics.lan) {
      throw new HttpError(404, `the usage metrics are off ${local ? 'on loopback' : 'across the LAN'}: an admin turns them on in Settings → Usage pull`);
    }
    if (local && settings.metrics.tokenOnLoopback && !viaMetricsToken(req) && signedInOf(req) === undefined) {
      throw new HttpError(401, 'the usage metrics need the metrics token, an API token or a session on loopback too: Settings → Usage pull');
    }
    const range = usageRangeOf({ range: settings.metrics.range }, o.clock.now(), settings.metrics.range);
    const rows = statsRowsOf(t, ownerOf(req), { ...range, grain: 'range', groupBy: [...USAGE_METRIC_LABELS], metrics: [...USAGE_METRICS], filters: {} });
    return reply.type('text/plain; version=0.0.4; charset=utf-8').header('cache-control', 'no-store')
      .send(usageMetricsText(rows, (Date.parse(range.to) - Date.parse(range.from)) / 1000));
  });
}
