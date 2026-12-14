// The agent routes (issue #3329, design.md "Agent routes"), in Settings, an admin's: which agent answers each caller and tier
// of the supporting calls — harness, provider, model and effort — and the fallback a call takes when that agent is
// unavailable. Kept in the database, never in a file; read at each call, so a change applies with no restart. `reset` puts
// the shipped default back.
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import {
  AGENT_CHOICE, AGENT_ROUTE_CALLERS, AGENT_ROUTE_TIERS, agentRouteMap, isAgentRouteCaller, tiersOf, TIER_MODELS, type AgentRoute, type AgentRouteCaller, type AgentRouteEntry,
} from '../../domain/agent-routes.ts';
import type { Clock } from '../../domain/ports.ts';
import { HttpError, parseWith } from '../errors.ts';
import type { Operation } from '../openapi-operation.ts';
import { signedInOf, type TenantParts } from '../tenants.ts';
import { personOf } from './sessions.ts';

type Guard = { onRequest: (req: FastifyRequest, reply: FastifyReply) => Promise<unknown> };

/** One entry: its agent and fallback (`null`: none), or `reset` to put the shipped default back. */
export const agentRouteBody = z.union([
  z.strictObject({ caller: z.string().max(140), tier: z.enum(AGENT_ROUTE_TIERS), agent: AGENT_CHOICE, fallback: AGENT_CHOICE.nullable().optional() }),
  z.strictObject({ caller: z.string().max(140), tier: z.enum(AGENT_ROUTE_TIERS), reset: z.literal(true) }),
]);

/** What `GET /api/agent-routes` answers: every entry, the callers and their tiers, and each tier's model. */
export interface AgentRoutesView { routes: AgentRouteEntry[]; callers: readonly AgentRouteCaller[]; tierModels: Record<string, string> }

export const AGENT_ROUTE_OPERATIONS: Operation[] = [
  { method: 'get', path: '/api/agent-routes', tag: 'Machines and usage', summary: 'The agent routes', description: 'Issue #3329: which agent answers each supporting call, by its caller (`fencing`, `triage`, `tldr`, `completion-review`, `plugin:<id>`, `plugin:*`, `questions:<level>`, `questions:*`, `review:<level>`, `review:*`, `room-watcher`, `conductor:<id>`, `conductor:*`, `issue-drafts`) and tier (`cheap`, `strong`): `agent` — `harness` (`claude-code`), `provider` (`anthropic`), `model` (absent: the caller\'s own, else the tier\'s; for a caller marked `open`, a run, else the job\'s routing), `effort` —, `fallback`, the agent a call takes when that one is unavailable, and `source` (`edited`, `default` or `shipped`). `callers` lists the callers and their tiers; `tierModels`, the model of each tier.', returns: '`AgentRoutesView`' },
  { method: 'post', path: '/ui/api/agent-routes', tag: 'Machines and usage', summary: 'Change one agent route', description: 'One entry, by `caller` and `tier`: `agent` and `fallback` (`null`: none), or `reset: true` for the shipped default (`agent_routes.changed`). Local, signed-in harnesses only. Applies from the next call, without a restart.', role: 'admin', body: agentRouteBody, returns: '`AgentRoutesView`', errors: [400] },
];

export const agentRoutesView = (t: Pick<TenantParts, 'store'>): AgentRoutesView => ({ routes: agentRouteMap(t.store.agentRoutes.list()), callers: AGENT_ROUTE_CALLERS, tierModels: TIER_MODELS });

const entryOf = (routes: readonly AgentRouteEntry[], caller: string, tier: string): AgentRoute | undefined => {
  const e = routes.find((r) => r.caller === caller && r.tier === tier);
  if (!e) return undefined;
  const { source: _source, ...route } = e;
  return route;
};

export function registerAgentRouteRoutes(app: FastifyInstance, o: { admin: Guard; tenant: (req: FastifyRequest) => TenantParts; clock: Clock }): void {
  app.get('/api/agent-routes', async (req) => agentRoutesView(o.tenant(req)));
  app.post('/ui/api/agent-routes', o.admin, async (req) => {
    const s = signedInOf(req);
    if (!s) throw new HttpError(401, 'sign in to change the agent routes');
    const t = o.tenant(req);
    const body = parseWith(agentRouteBody, req.body);
    if (!isAgentRouteCaller(body.caller)) throw new HttpError(400, `no caller ${body.caller} takes an agent route`);
    if (!tiersOf(body.caller).includes(body.tier)) throw new HttpError(400, `${body.caller} names no ${body.tier} tier`);
    return t.store.tx(() => {
      const from = entryOf(agentRoutesView(t).routes, body.caller, body.tier);
      if ('reset' in body) t.store.agentRoutes.reset(body.caller, body.tier);
      else t.store.agentRoutes.put({ caller: body.caller, tier: body.tier, agent: body.agent, ...(body.fallback ? { fallback: body.fallback } : {}), edited: { at: o.clock.now().toISOString(), by: personOf(s) } });
      const view = agentRoutesView(t), to = entryOf(view.routes, body.caller, body.tier);
      const same = JSON.stringify({ ...from, edited: undefined }) === JSON.stringify({ ...to, edited: undefined }) && Boolean(from?.edited) === Boolean(to?.edited);
      if (!same) {
        t.store.events.append({ type: 'agent_routes.changed', data: { caller: body.caller, tier: body.tier, ...(from ? { from: plain(from) } : {}), ...(to ? { to: plain(to) } : {}), reset: 'reset' in body, by: personOf(s) } });
      }
      return view;
    });
  });
}

/** An entry as its event keeps it: its agent and fallback. */
const plain = (r: AgentRoute): Pick<AgentRoute, 'agent' | 'fallback'> => ({ agent: r.agent, ...(r.fallback ? { fallback: r.fallback } : {}) });
