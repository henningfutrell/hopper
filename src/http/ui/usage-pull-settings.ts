// The usage pull settings (issue #3076 part 2, design.md "Usage pull"): the defaults of the usage stats and the usage pull,
// their page size and cap, the most buckets, the follow interval, and the usage metrics on loopback and across the LAN. Read
// at GET /api/usage-pull-settings; an admin changes any of them (POST /ui/api/usage-pull-settings,
// `usage_pull.settings_changed`). Read at each read of the usage stats, pull and metrics, so a change applies without a restart.
// The metrics token (part 4): an admin mints one (the answer is the one place its value shows) or revokes it; a read shows only
// when it was minted and by whom. The usage OTLP export (part 5, `otlp`): a change that turns it on with no URL or no signal,
// or names a URL that is no OTLP base URL, is refused. The usage collectors (part 6, `collectors`): the usage source
// instances whose `collect` the hopper calls, how often, and how far back a first collect reads; GET /api/usage/collectors
// lists each collector with its watermark and its last collect.
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { COLLECTOR_NAME, USAGE_OTLP_SIGNALS, USAGE_PULL_BOUNDS, USAGE_PULL_FORMATS, usageOtlpProblem, usageOtlpUrl, usagePullSettingsOf, usagePullSettingsPatch, type UsagePullSettings } from '../../domain/usage-pull-settings.ts';
import { USAGE_GRAINS, USAGE_RANGES } from '../../domain/usage-stats.ts';
import { metricsTokenId, metricsTokenView, mintMetricsToken, type UsageMetricsTokenView } from '../../domain/usage-metrics-token.ts';
import { credentialStepOf } from '../credential-uses.ts';
import { HttpError, parseWith } from '../errors.ts';
import type { Operation } from '../openapi-operation.ts';
import { signedInOf, userIdOf, type TenantParts } from '../tenants.ts';
import { personOf } from './sessions.ts';

type Guard = { onRequest: (req: FastifyRequest, reply: FastifyReply) => Promise<unknown> };

const B = USAGE_PULL_BOUNDS;
const int = ([lo, hi]: readonly [number, number]) => z.number().int().min(lo).max(hi);

/** Any of the settings; in `metrics` and `otlp`, any of theirs. One left out keeps its value. */
export const usagePullSettingsBody = z.strictObject({
  defaultRange: z.enum(USAGE_RANGES).optional(), defaultGrain: z.enum(USAGE_GRAINS).optional(), defaultFormat: z.enum(USAGE_PULL_FORMATS).optional(),
  pageSize: int(B.pageSize).optional(), pageMax: int(B.pageMax).optional(), maxBuckets: int(B.maxBuckets).optional(), followSeconds: int(B.followSeconds).optional(),
  metrics: z.strictObject({ loopback: z.boolean().optional(), lan: z.boolean().optional(), range: z.enum(USAGE_RANGES).optional(), tokenOnLoopback: z.boolean().optional() }).optional(),
  otlp: z.strictObject({
    on: z.boolean().optional(), url: z.string().max(2000).optional(), signals: z.array(z.enum(USAGE_OTLP_SIGNALS)).max(USAGE_OTLP_SIGNALS.length).optional(),
    intervalSeconds: int(B.otlpIntervalSeconds).optional(), batchSize: int(B.otlpBatchSize).optional(),
  }).optional(),
  collectors: z.strictObject({
    on: z.array(z.string().regex(COLLECTOR_NAME)).max(100).optional(), intervalSeconds: int(B.collectorIntervalSeconds).optional(), lookbackDays: int(B.collectorLookbackDays).optional(),
  }).optional(),
}).refine((b) => Object.values(b).some((v) => v !== undefined), { message: 'name one of defaultRange, defaultGrain, defaultFormat, pageSize, pageMax, maxBuckets, followSeconds, metrics, otlp, collectors' });

export const USAGE_PULL_SETTINGS_OPERATIONS: Operation[] = [
  { method: 'get', path: '/api/usage-pull-settings', tag: 'Machines and usage', summary: 'The usage pull settings', description: 'Issue #3076 part 2: the knobs of the usage stats (`GET /api/usage/stats`), the usage pull (`GET /api/usage/pull`) and the usage metrics (`GET /api/usage/metrics`). `defaultRange`: the range a stats query that names none reads (`hour`, `day`, `week`, `month`; default `week`). `defaultGrain`: the grain a stats query that names none reads (`minute` … `month`; default `day`). `defaultFormat`: the format a read that names none answers (`json`, `ndjson`, `csv`; default `json`). `pageSize`: the page a read that names no `limit` gets (default 1000; never more than `pageMax`). `pageMax`: the most a read may ask for (default 10 000, at most 100 000). `maxBuckets`: a stats query of more buckets is refused (default 50 000). `followSeconds`: how often `hopper usage pull --follow` pulls again when it names no `--interval` (1 to 3600, default 15); the pull answers it. `metrics`: the usage metrics on loopback (`loopback`, default on) and across the LAN or the public URL, still with a session, an API token or the metrics token (`lan`, default off), the range they sum (`range`, default `day`), and `tokenOnLoopback` (part 4, default off): on loopback too, only with a session, an API token or the metrics token. `otlp` (part 5): the usage OTLP export, off by default (`on`); while on, every `intervalSeconds` (10 to 86 400, default 60) the usage stats of the `metrics.range` go to `<url>/v1/metrics` as OTLP gauges with the names and labels of the usage metrics, and the usage events kept since the last export go to `<url>/v1/logs` as OTLP log records, at most `batchSize` a request (1 to 10 000, default 1000), each with the columns of the usage pull as attributes. Only the `signals` named (`metrics`, `logs`; default both). OTLP over HTTP and JSON, no credential sent. `url`: the OTLP base URL, http or https, with no user, password, query or fragment. `collectors` (part 6): `on`, the names of the usage source instances whose `collect` the hopper calls (none by default; `GET /api/usage/collectors` lists the collectors), every `intervalSeconds` each (10 to 86 400, default 300), and `lookbackDays`, how far back the first collect of each reads (1 to 3650, default 30).', returns: '`UsagePullSettings`' },
  { method: 'post', path: '/ui/api/usage-pull-settings', tag: 'Machines and usage', summary: 'Change the usage pull settings', description: 'Any of the settings; in `metrics`, `otlp` and `collectors`, any of theirs (`collectors.on` is replaced whole); one left out keeps its value (`usage_pull.settings_changed`). Applies from the next read, without a restart. 400: a bad value, a page size above the cap, the OTLP export on with no URL or no signal, a URL that is no OTLP base URL, or nothing named.', role: 'admin', body: usagePullSettingsBody, returns: '`UsagePullSettings`', errors: [400] },
  { method: 'get', path: '/api/usage-pull-settings/metrics-token', tag: 'Machines and usage', summary: 'The metrics token: whether one is set', description: 'Issue #3076 part 4. `token`: when the metrics token was minted (`mintedAt`) and by whom (`by`), or null when none is set. Never the token or its hash.', returns: '`UsageMetricsTokenView`' },
  { method: 'post', path: '/ui/api/usage-pull-settings/metrics-token', tag: 'Machines and usage', summary: 'Mint the metrics token', description: 'Issue #3076 part 4. Mints the user\'s metrics token, `hopper_mt_…`, and replaces the one before (`usage_pull.metrics_token_minted`, `replaced`). A scraper sends it as `Authorization: Bearer hopper_mt_…` to read `GET /api/usage/metrics`, on loopback and, while `metrics.lan` is on, across the LAN or the public URL; it reads nothing else and does not expire. Only its hash is kept: this answer is the one place its value shows.', role: 'admin', returns: '`{ token, mintedAt, by }`' },
  { method: 'post', path: '/ui/api/usage-pull-settings/metrics-token/revoke', tag: 'Machines and usage', summary: 'Revoke the metrics token', description: 'Issue #3076 part 4. Removes the metrics token (`usage_pull.metrics_token_revoked`): a scrape with it is refused from the next request. 404: no metrics token is set.', role: 'admin', returns: '`{ token: null }`', errors: [404] },
];

export const usagePullSettingsView = (t: Pick<TenantParts, 'store'>): UsagePullSettings => usagePullSettingsOf(t.store.settings.getUsagePull());

export function registerUsagePullSettingsRoutes(app: FastifyInstance, o: { admin: Guard; tenant: (req: FastifyRequest) => TenantParts; clock: { now(): Date } }): void {
  app.get('/api/usage-pull-settings', async (req) => usagePullSettingsView(o.tenant(req)));
  app.post('/ui/api/usage-pull-settings', o.admin, async (req) => {
    const s = signedInOf(req);
    if (!s) throw new HttpError(401, 'sign in to change the usage pull settings');
    const patch = parseWith(usagePullSettingsBody, req.body);
    const t = o.tenant(req);
    t.store.tx(() => {
      const from = usagePullSettingsView(t);
      const to = usagePullSettingsPatch(from, patch);
      if (to.pageSize < (patch.pageSize ?? from.pageSize)) throw new HttpError(400, `pageSize ${patch.pageSize ?? from.pageSize} is above pageMax ${to.pageMax}`);
      const otlp = { ...from.otlp, ...Object.fromEntries(Object.entries(patch.otlp ?? {}).filter(([, v]) => v !== undefined)) };
      const otlpProblem = usageOtlpProblem({ ...otlp, url: usageOtlpUrl(otlp.url) });
      if (otlpProblem) throw new HttpError(400, otlpProblem);
      if (JSON.stringify(from) === JSON.stringify(to)) return;
      t.store.settings.setUsagePull(to);
      t.store.events.append({ type: 'usage_pull.settings_changed', data: { from, to, by: personOf(s) } });
    });
    return usagePullSettingsView(t);
  });
  app.get('/api/usage-pull-settings/metrics-token', async (req): Promise<UsageMetricsTokenView> => metricsTokenView(o.tenant(req).store.settings.getUsageMetricsToken()));
  app.post('/ui/api/usage-pull-settings/metrics-token', o.admin, async (req) => {
    const s = signedInOf(req);
    if (!s) throw new HttpError(401, 'sign in to mint the metrics token');
    const t = o.tenant(req), by = personOf(s), userId = userIdOf(req)!;
    const { token, record } = mintMetricsToken(o.clock.now().toISOString(), by);
    t.store.tx(() => {
      const was = t.store.settings.getUsageMetricsToken();
      t.store.settings.setUsageMetricsToken(record);
      t.store.events.append({ type: 'usage_pull.metrics_token_minted', data: { by, replaced: was !== undefined } });
      // The key history (issue #3407 part 2): the new token's mint, and the end of the one it replaced.
      if (was) credentialStepOf(req, { userId, credential: { tokenId: metricsTokenId(was.hash), label: 'metrics token' }, action: 'metrics_token.revoked', reason: 'replaced by a new metrics token' });
      credentialStepOf(req, { userId, credential: { tokenId: metricsTokenId(record.hash), label: 'metrics token' }, action: 'metrics_token.minted', reason: `by ${by}` });
    });
    return { token, mintedAt: record.mintedAt, by };
  });
  app.post('/ui/api/usage-pull-settings/metrics-token/revoke', o.admin, async (req) => {
    const s = signedInOf(req);
    if (!s) throw new HttpError(401, 'sign in to revoke the metrics token');
    const t = o.tenant(req);
    t.store.tx(() => {
      const was = t.store.settings.getUsageMetricsToken();
      if (was === undefined) throw new HttpError(404, 'no metrics token is set');
      t.store.settings.setUsageMetricsToken(undefined);
      t.store.events.append({ type: 'usage_pull.metrics_token_revoked', data: { by: personOf(s) } });
      credentialStepOf(req, { userId: userIdOf(req)!, credential: { tokenId: metricsTokenId(was.hash), label: 'metrics token' }, action: 'metrics_token.revoked', reason: `by ${personOf(s)}` });
    });
    return { token: null };
  });
}
