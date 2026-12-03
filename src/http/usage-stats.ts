// Usage pull's reads (issue #3076, design.md "Usage pull"): GET /api/usage/stats, the usage stats of the request's user's
// usage events — by a time grain and the dimensions asked for, with the request stats and the cost by their price book —,
// and GET /api/usage/pull, the events themselves in the order kept, after a watermark, so a sync resumes where it stopped.
// JSON, NDJSON or CSV. Counts and identifiers only: no text of a prompt or an answer. Read only. GET /api/usage/collectors
// (part 6): the usage collectors, each with its watermark and its last collect.
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { usagePullQuery, usageStatsQuery } from '../domain/usage-pull-query.ts';
import { NO_VALUE } from '../domain/usage-stats.ts';
import type { Clock } from '../domain/ports.ts';
import { usagePullAnswer, usageStatsAnswer, type UsageAnswer } from '../engine/usage-pull.ts';
import { parseWith } from './errors.ts';
import type { Operation } from './openapi-operation.ts';
import type { TenantParts } from './tenants.ts';
import { ownerOf } from './ui/usage-attribution.ts';
import { usagePullSettingsView } from './ui/usage-pull-settings.ts';
import { DEFAULT_USAGE_PULL_SETTINGS } from '../domain/usage-pull-settings.ts';

export { statsRowsOf, type StatsAsk } from '../engine/usage-pull.ts';

const FILTERS = 'Filters, each a comma list of values (any one of them matches): `user`, `project` (the job\'s attributed project, issue #3021), `repository` (`owner/name`), `job`, `machine`, `harness`, `model`, `provider`, `account`, `status` (`ok`, `error`).';
export const USAGE_STATS_OPERATIONS: Operation[] = [
  { method: 'get', path: '/api/usage/stats', tag: 'Machines and usage', summary: 'The usage stats: token counts, request stats and cost of the usage events, by time grain and the dimensions asked for', description: `The request's user's usage events (issue #3019) summed (issue #3076). Range: \`range\` (\`hour\`, \`day\`, \`week\`, \`month\`: the last 1 hour, 24 hours, 7 days or 30 days up to now; default \`week\`), or \`from\` and \`to\` (a date or a time; \`to\` not in it, default now). \`grain\`: \`minute\`, \`hour\`, \`day\` (default), \`week\` (from Monday) or \`month\`, UTC; each row is one bucket, its start in \`bucket\`; a range of more than ${DEFAULT_USAGE_PULL_SETTINGS.maxBuckets} (Settings → Usage pull) buckets is refused. \`groupBy\`: a comma list of \`user\`, \`project\`, \`repository\`, \`job\`, \`machine\`, \`harness\`, \`model\`, \`provider\`, \`account\`, \`status\`; a row's \`group\` names its value of each, \`${NO_VALUE}\` for none. ${FILTERS} \`metrics\`: a comma list of the sets to answer, all by default: \`tokens\` (\`input\`, \`output\`, \`cacheRead\`, \`cacheWrite\`, \`reasoning\`, \`total\`), \`requests\` (\`calls\`, \`turns\`, \`jobs\`), \`latency\` (over the calls with a duration: \`timedCalls\`, \`meanMs\`, \`p50Ms\`, \`p95Ms\`, \`p99Ms\`), \`errors\` (\`errors\`, \`errorRate\`, \`retriedCalls\`, \`retryRate\` — the share of calls retried —, \`retries\`), \`cache\` (\`cacheHitRate\`: cache read over all prompt tokens, input plus cache read plus cache write; \`cacheWriteShare\`: cache write over the same), \`cost\` (\`equivalentUsd\`, the list-price equivalent by the user's price book at the day of each call, unrounded; \`billedUsd\`, its part on accounts that are not on a subscription; \`subscriptionUsd\`, the rest; \`unpricedCalls\`, the calls of a model with no price). Rows by bucket, then group; paged: \`limit\` (default ${DEFAULT_USAGE_PULL_SETTINGS.pageSize}, at most ${DEFAULT_USAGE_PULL_SETTINGS.pageMax}; both Settings → Usage pull; 400 above the cap), \`next\` the \`cursor\` of the next page. \`format\`: \`json\` (default), \`ndjson\` (one row per line), \`csv\` (\`text/csv\`, a header line first). Counts and identifiers only: never the text of a prompt or an answer. 400: a bad query.`, query: usageStatsQuery, returns: '`UsageStatsView` `{ from, to, grain, groupBy, metrics, rows: UsageStat[], next?: string }`, or NDJSON, or CSV', errors: [400] },
  { method: 'get', path: '/api/usage/pull', tag: 'Machines and usage', summary: 'The usage pull: the usage events in the order kept, after a watermark', description: `The request's user's usage events (issue #3019) in the order the hopper kept them (issue #3076), for a sync: \`after\`, the watermark — the \`watermark\` the pull before answered (default 0, from the first) —; the events kept after it, at most \`limit\` (default ${DEFAULT_USAGE_PULL_SETTINGS.pageSize}, at most ${DEFAULT_USAGE_PULL_SETTINGS.pageMax}; both Settings → Usage pull; 400 above the cap). \`watermark\`: the \`seq\` of the last event answered, else the \`after\` given; \`more\`: the page was full, so pull again at once. \`followSeconds\`: how often a sync that follows pulls again (Settings → Usage pull). The watermark is kept in the database, so it holds across a restart; an event read late (a session log read at a checkpoint) comes after the ones kept before it, whatever its time. \`from\`, \`to\`: only events whose time is in it. ${FILTERS} Each event as \`GET /api/usage/events\` gives it (its \`costUsd\` priced again by the user's price book), with \`seq\`, \`repository\`, \`user\` and \`project\`. \`format\`: \`json\` (default), \`ndjson\` (one event per line, then a last line \`{ watermark, more }\`), \`csv\` (\`text/csv\`, a header line first; the watermark in the header \`x-hopper-watermark\`, \`more\` in \`x-hopper-more\`). Counts and identifiers only: never the text of a prompt or an answer. 400: a bad query.`, query: usagePullQuery, returns: '`UsagePullView` `{ events: PulledEvent[], watermark: string, more: boolean, followSeconds: number }`, or NDJSON, or CSV', errors: [400] },
  { method: 'get', path: '/api/usage/collectors', tag: 'Machines and usage', summary: 'The usage collectors: each with its watermark and its last collect', description: 'Issue #3076 part 6. A usage collector is a usage source instance (Plugins) whose plugin can `collect`: read model calls from a usage or billing source the user already granted, since a watermark of its own. While it is on (`collectors.on` in the usage pull settings), the hopper collects every `collectors.intervalSeconds` and keeps the calls as usage events of no job (`source` `collector`, `session` `collector:<name>`), so `GET /api/usage/stats`, `GET /api/usage/pull`, the usage metrics and the sinks read them. Each collector: `name`, `on`, its `watermark`, when it last collected (`lastCollectedAt`), how many calls it answered (`lastCalls`) and how many were new (`lastKept`); `lastFailedAt` and `lastError` while its newest collect failed. Never a call or a credential.', returns: '`{ collectors: UsageCollectorView[] }`' },
];

/** A read's answer: its JSON view as is, else its text with its type and headers. */
const send = <V>(reply: FastifyReply, a: UsageAnswer<V>): V | FastifyReply => (a.format === 'json' ? a.view : reply.type(a.contentType).headers(a.headers).send(a.text));

export function usageStatsRoutes(app: FastifyInstance, o: { tenant: (req: FastifyRequest) => TenantParts; clock: Clock }): void {
  app.get('/api/usage/stats', async (req, reply) => {
    const t = o.tenant(req);
    return send(reply, usageStatsAnswer(t.store, ownerOf(req), parseWith(usageStatsQuery, req.query), o.clock.now(), usagePullSettingsView(t)));
  });

  app.get('/api/usage/collectors', async (req) => ({ collectors: o.tenant(req).usageCollectors.list() }));

  app.get('/api/usage/pull', async (req, reply) => {
    const t = o.tenant(req);
    return send(reply, usagePullAnswer(t.store, ownerOf(req), parseWith(usagePullQuery, req.query), usagePullSettingsView(t)));
  });
}
