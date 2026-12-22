// The health list (issue #3341, design.md "The health list"): GET /api/red, every current red item across the hopper, each
// with its cause and a suggested fix, read at each ask (src/red/collect.ts); GET /api/red-settings, its knobs. The knobs'
// change is the UI's (src/http/ui/red-settings.ts). `hopper red` and an agent with a grant read the same route. The summary
// /api/health carries (issue #3405) is kept from each list read: by GET /api/red, or in the background for a health ask.
import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { Clock } from '../domain/ports.ts';
import type { RedSummary } from '../domain/red.ts';
import { collectRed, redSettingsIn, type RedReads } from '../red/collect.ts';
import type { RedSummaries } from '../red/summary.ts';
import type { InstanceAdmin } from './instance-admin.ts';
import { signedInOf, userIdOf, type TenantParts } from './tenants.ts';
import { viewFor } from '../domain/drift.ts';

/** What the collector reads of a user's parts: a component watcher of the instance only for the hopper's admin, as its own route. */
export function redReadsOf(t: TenantParts, instanceAdmin: boolean): RedReads {
  return {
    store: t.store,
    sources: () => t.registry.statuses(),
    pluginErrors: () => t.plugins.report().errors,
    unhealthyLanes: async () => (await t.engine.getMachines()).flatMap((m) => m.unhealthyLanes ?? []),
    componentWatchers: () => viewFor(t.githubProxy.componentWatchers.view(), instanceAdmin).watchers,
    failingMcpServers: () => t.mcpHealth.failingAttached(), failedIndexRefreshes: () => t.indexRefreshes.failed(),
  };
}

interface RedRouteDeps { tenant: (req: FastifyRequest) => TenantParts; clock: Clock; instanceAdmin: InstanceAdmin; summaries: RedSummaries }

/** Whether the request reads the instance's component watchers too, and the key of its summary: its user and that. */
function readerOf(req: FastifyRequest, o: Pick<RedRouteDeps, 'instanceAdmin'>): { admin: boolean; key: string } {
  const s = signedInOf(req), admin = !s || o.instanceAdmin(s);
  return { admin, key: `${userIdOf(req) ?? ''}:${admin ? 'admin' : 'user'}` };
}

/** The summary of the request's health list for /api/health, as kept; never waits on the store. A request with no user: none. */
export function redHealthOf(o: RedRouteDeps): (req: FastifyRequest) => RedSummary | undefined {
  return (req) => {
    if (userIdOf(req) === undefined) return undefined;
    const { admin, key } = readerOf(req, o), t = o.tenant(req);
    return o.summaries.peek(key, () => collectRed(redReadsOf(t, admin), o.clock.now()));
  };
}

export function redRoutes(app: FastifyInstance, o: RedRouteDeps): void {
  app.get('/api/red', async (req, reply) => {
    reply.header('cache-control', 'no-store');
    const { admin, key } = readerOf(req, o);
    const list = await collectRed(redReadsOf(o.tenant(req), admin), o.clock.now());
    o.summaries.keep(key, list);
    return list;
  });
  app.get('/api/red-settings', async (req) => redSettingsIn(o.tenant(req).store));
}
