// The health list (issue #3341, design.md "The health list"): GET /api/red, every current red item across the hopper, each
// with its cause and a suggested fix, read at each ask (src/red/collect.ts); GET /api/red-settings, its knobs. The knobs'
// change is the UI's (src/http/ui/red-settings.ts). `hopper red` and an agent with a grant read the same route.
import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { Clock } from '../domain/ports.ts';
import { collectRed, redSettingsIn, type RedReads } from '../red/collect.ts';
import type { InstanceAdmin } from './instance-admin.ts';
import { signedInOf, type TenantParts } from './tenants.ts';
import { viewFor } from '../domain/drift.ts';

/** What the collector reads of a user's parts: a component watcher of the instance only for the hopper's admin, as its own route. */
export function redReadsOf(t: TenantParts, instanceAdmin: boolean): RedReads {
  return {
    store: t.store,
    sources: () => t.registry.statuses(),
    pluginErrors: () => t.plugins.report().errors,
    unhealthyLanes: async () => (await t.engine.getMachines()).flatMap((m) => m.unhealthyLanes ?? []),
    componentWatchers: () => viewFor(t.githubProxy.componentWatchers.view(), instanceAdmin).watchers,
  };
}

export function redRoutes(app: FastifyInstance, o: { tenant: (req: FastifyRequest) => TenantParts; clock: Clock; instanceAdmin: InstanceAdmin }): void {
  app.get('/api/red', async (req, reply) => {
    reply.header('cache-control', 'no-store');
    const s = signedInOf(req);
    return collectRed(redReadsOf(o.tenant(req), !s || o.instanceAdmin(s)), o.clock.now());
  });
  app.get('/api/red-settings', async (req) => redSettingsIn(o.tenant(req).store));
}
