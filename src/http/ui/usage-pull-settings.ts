// The usage pull settings (issue #3076 part 2, design.md "Usage pull"): the defaults of the usage stats and the usage pull,
// their page size and cap, the most buckets, the follow interval, and the usage metrics on loopback and across the LAN. Read
// at GET /api/usage-pull-settings; an admin changes any of them (POST /ui/api/usage-pull-settings,
// `usage_pull.settings_changed`). Read at each read of the usage stats, pull and metrics, so a change applies without a restart.
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { USAGE_PULL_BOUNDS, USAGE_PULL_FORMATS, usagePullSettingsOf, usagePullSettingsPatch, type UsagePullSettings } from '../../domain/usage-pull-settings.ts';
import { USAGE_GRAINS, USAGE_RANGES } from '../../domain/usage-stats.ts';
import { HttpError, parseWith } from '../errors.ts';
import type { Operation } from '../openapi-operation.ts';
import { signedInOf, type TenantParts } from '../tenants.ts';
import { personOf } from './sessions.ts';

type Guard = { onRequest: (req: FastifyRequest, reply: FastifyReply) => Promise<unknown> };

const B = USAGE_PULL_BOUNDS;
const int = ([lo, hi]: readonly [number, number]) => z.number().int().min(lo).max(hi);

/** Any of the settings; in `metrics`, any of its. One left out keeps its value. */
export const usagePullSettingsBody = z.strictObject({
  defaultRange: z.enum(USAGE_RANGES).optional(), defaultGrain: z.enum(USAGE_GRAINS).optional(), defaultFormat: z.enum(USAGE_PULL_FORMATS).optional(),
  pageSize: int(B.pageSize).optional(), pageMax: int(B.pageMax).optional(), maxBuckets: int(B.maxBuckets).optional(), followSeconds: int(B.followSeconds).optional(),
  metrics: z.strictObject({ loopback: z.boolean().optional(), lan: z.boolean().optional(), range: z.enum(USAGE_RANGES).optional() }).optional(),
}).refine((b) => Object.values(b).some((v) => v !== undefined), { message: 'name one of defaultRange, defaultGrain, defaultFormat, pageSize, pageMax, maxBuckets, followSeconds, metrics' });

export const USAGE_PULL_SETTINGS_OPERATIONS: Operation[] = [
  { method: 'get', path: '/api/usage-pull-settings', tag: 'Machines and usage', summary: 'The usage pull settings', description: 'Issue #3076 part 2: the knobs of the usage stats (`GET /api/usage/stats`), the usage pull (`GET /api/usage/pull`) and the usage metrics (`GET /api/usage/metrics`). `defaultRange`: the range a stats query that names none reads (`hour`, `day`, `week`, `month`; default `week`). `defaultGrain`: the grain a stats query that names none reads (`minute` … `month`; default `day`). `defaultFormat`: the format a read that names none answers (`json`, `ndjson`, `csv`; default `json`). `pageSize`: the page a read that names no `limit` gets (default 1000; never more than `pageMax`). `pageMax`: the most a read may ask for (default 10 000, at most 100 000). `maxBuckets`: a stats query of more buckets is refused (default 50 000). `followSeconds`: how often `hopper usage pull --follow` pulls again when it names no `--interval` (1 to 3600, default 15); the pull answers it. `metrics`: the usage metrics on loopback (`loopback`, default on) and across the LAN or the public URL, still with a session or an API token (`lan`, default off), and the range they sum (`range`, default `day`).', returns: '`UsagePullSettings`' },
  { method: 'post', path: '/ui/api/usage-pull-settings', tag: 'Machines and usage', summary: 'Change the usage pull settings', description: 'Any of the settings; in `metrics`, any of its; one left out keeps its value (`usage_pull.settings_changed`). Applies from the next read, without a restart. 400: a bad value, a page size above the cap, or nothing named.', role: 'admin', body: usagePullSettingsBody, returns: '`UsagePullSettings`', errors: [400] },
];

export const usagePullSettingsView = (t: Pick<TenantParts, 'store'>): UsagePullSettings => usagePullSettingsOf(t.store.settings.getUsagePull());

export function registerUsagePullSettingsRoutes(app: FastifyInstance, o: { admin: Guard; tenant: (req: FastifyRequest) => TenantParts }): void {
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
      if (JSON.stringify(from) === JSON.stringify(to)) return;
      t.store.settings.setUsagePull(to);
      t.store.events.append({ type: 'usage_pull.settings_changed', data: { from, to, by: personOf(s) } });
    });
    return usagePullSettingsView(t);
  });
}
