// The routing policy (issue #3020, design.md "Routing policy"): GET /api/routing-policy shows the org record (the
// hopper's: its org and project rules and its overrides) and the user's record, each with its version history;
// GET /api/routing-policy/dry-run answers which model and rules a job of this work (and its own job rule) would get, and changes nothing. The
// hopper's admin saves the org rules, grants and removes overrides, and rolls the org record back; the user's admin does
// the same for the user's rules. An API token changes no org rule and grants no override: agents and API tokens can only
// narrow, and the user layer only narrows. Every change is a new version and a `routing_policy.changed` event, the audit row.
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { modelRouteOf, modelRoutingOf } from '../../domain/model-routing.ts';
import {
  JOB_POLICY, ORG_RULES, OVERRIDE_BODY, USER_RULES, effectivePolicy, type JobPolicy, policyChoice, rolledBack, savedPolicy, type PolicyDryRun, type RoutingPolicyRecord,
} from '../../domain/routing-policy.ts';
import type { Clock, InstanceEvents, InstanceSettingsRepository } from '../../domain/ports.ts';
import { HttpError, parseWith } from '../errors.ts';
import type { Operation } from '../openapi-operation.ts';
import { signedInOf, type TenantParts } from '../tenants.ts';
import { personOf } from './sessions.ts';

type Guard = { onRequest: (req: FastifyRequest, reply: FastifyReply) => Promise<unknown> };
type Change = 'rules' | 'override_granted' | 'override_removed' | 'rolled_back';

const rulesBody = (rules: typeof ORG_RULES) => z.strictObject({ rules });
const orgRulesBody = rulesBody(ORG_RULES), userRulesBody = rulesBody(USER_RULES);
const removeBody = z.strictObject({ name: z.string().trim().min(1) });
const rollbackBody = z.strictObject({ version: z.number().int().min(1) });
const dryRunQuery = z.strictObject({
  repo: z.string().optional(), labels: z.string().optional(), title: z.string().optional(), body: z.string().optional(),
  executor: z.string().optional(), model: z.string().optional(), kind: z.enum(['code', 'research', 'proposal', 'tend']).optional(),
  routingPolicy: z.string().optional(),
});

/** The dry run's job rule (part 9): the JSON a direct job's `routingPolicy` takes, checked the same way. */
function jobRuleOf(text: string | undefined): JobPolicy | undefined {
  if (text === undefined) return undefined;
  let v: unknown;
  try { v = JSON.parse(text); } catch (e) { throw new HttpError(400, `routingPolicy: not JSON (${(e as Error).message})`); }
  const r = JOB_POLICY.safeParse(v);
  if (!r.success) throw new HttpError(400, `routingPolicy: ${r.error.issues.map((i) => `${i.path.join('.') || 'rule'}: ${i.message}`).join('; ')}`);
  return r.data as JobPolicy;
}

const DRY = 'Read only: it changes nothing.';
export const ROUTING_POLICY_OPERATIONS: Operation[] = [
  { method: 'get', path: '/api/routing-policy', tag: 'Machines and usage', summary: 'Routing policy', description: 'Issue #3020: the routing policy\'s records — `org` (the hopper\'s: rules of the `org` and `project` layers, and the admin\'s `overrides`) and `user` (this user\'s rules, layer `user`) —, each with its `version` and `history` (each saved version, for rollback). A rule: `name`, `layer`, `on`, `match` (`repo`, a glob; `label`), and `guard` (guardrails: `executors`, `models` (globs), `frontier`, `fastMode` `standard` or `block`, `maxEffort` per model glob, `jobTokens`, `dayTokens` and `monthTokens` (a day and a month cap), `promptRules` and `contentChecks` (off: the rogue prompt rules do not look at the job\'s model calls; no content check may read its prompts), `usageRetentionDays` (1 to 3650: its usage events are kept at most that many days)) or `prefer` (preferences: `frontier` and `efficient` models, `models` order, `effort`, `speed`). Guardrails narrow from the org layer down; an unexpired override widens the org layer for its user or repository; preferences take the most specific layer (job labels `hopper:effort-<effort>`, `hopper:speed-<speed>` over user over project over org); in a layer the first matching rule wins. With no rule, nothing changes.', returns: '`{ org, user }`' },
  { method: 'get', path: '/api/routing-policy/dry-run', tag: 'Machines and usage', summary: 'Routing policy dry run', description: `For work named by the query (\`repo\`, \`labels\` comma-separated, \`title\`, \`body\`, \`kind\`, \`executor\`, \`model\`, and \`routingPolicy\`: a job's own rule as JSON, as a direct job takes it — the job layer, after its labels): the effective policy (its guardrails and preferences, with the rule that set each, and every rule that fired), what model routing would choose, and the policy's outcome — the model, the advisory effort and speed, the caps and why, or the refusal. ${DRY}`, returns: '`PolicyDryRun`', errors: [400] },
  { method: 'post', path: '/ui/api/routing-policy/org', tag: 'Machines and usage', summary: 'Save the org routing rules', description: 'Only the instance admin, never with an API token. `rules`: the whole list of `org` and `project` rules (a project rule names `match.repo`), names unique. A new version and `routing_policy.changed`; the next job at intake reads it.', role: 'admin', body: orgRulesBody, returns: 'the org record', errors: [400, 403] },
  { method: 'post', path: '/ui/api/routing-policy/user', tag: 'Machines and usage', summary: 'Save the user routing rules', description: 'The whole list of `user` rules, names unique. A user rule can narrow a guardrail, never widen it. A new version and `routing_policy.changed`.', role: 'admin', body: userRulesBody, returns: 'the user record', errors: [400] },
  { method: 'post', path: '/ui/api/routing-policy/overrides', tag: 'Machines and usage', summary: 'Grant a routing policy override', description: 'Only the instance admin, never with an API token. `name`, `user` (a user id) or `repo` (a glob), `widen` (guardrails that replace the org layer\'s for it), `reason` and `expires` (an ISO time in the future). A name given again replaces that override. A new version and `routing_policy.changed` (`override_granted`).', role: 'admin', body: OVERRIDE_BODY, returns: 'the org record', errors: [400, 403] },
  { method: 'post', path: '/ui/api/routing-policy/overrides/remove', tag: 'Machines and usage', summary: 'Remove a routing policy override', description: 'Only the instance admin. `name`. A new version and `routing_policy.changed` (`override_removed`).', role: 'admin', body: removeBody, returns: 'the org record', errors: [400, 403, 404] },
  { method: 'post', path: '/ui/api/routing-policy/org/rollback', tag: 'Machines and usage', summary: 'Roll the org routing policy back', description: 'Only the instance admin, never with an API token. `version`: one in the org record\'s `history`; its rules and overrides become a new version (`routing_policy.changed`, `rolled_back`).', role: 'admin', body: rollbackBody, returns: 'the org record', errors: [400, 403, 404] },
  { method: 'post', path: '/ui/api/routing-policy/user/rollback', tag: 'Machines and usage', summary: 'Roll the user routing policy back', description: '`version`: one in the user record\'s `history`; its rules become a new version (`routing_policy.changed`, `rolled_back`).', role: 'admin', body: rollbackBody, returns: 'the user record', errors: [400, 404] },
];

type OrgSettings = Pick<InstanceSettingsRepository, 'getRoutingPolicy' | 'setRoutingPolicy'>;

export function registerRoutingPolicyRoutes(app: FastifyInstance, o: {
  instance: Guard; admin: Guard; tenant: (req: FastifyRequest) => TenantParts; settings: OrgSettings; events?: Pick<InstanceEvents, 'append'>; clock: Clock;
}): void {
  const by = (req: FastifyRequest, own: boolean): string => {
    const s = signedInOf(req);
    if (!s) throw new HttpError(401, 'sign in to change the routing policy');
    if (!own && s.kind === 'api') throw new HttpError(403, 'an API token cannot change the org routing policy or grant an override: agents and API tokens can only narrow it');
    return personOf(s);
  };
  const changed = (req: FastifyRequest, scope: 'org' | 'user', was: RoutingPolicyRecord, to: RoutingPolicyRecord, change: Change, rolledBackTo?: number) => {
    const data = { scope, version: to.version, from: { rules: was.rules, overrides: was.overrides }, to: { rules: to.rules, overrides: to.overrides }, by: by(req, scope === 'user'), change, ...(rolledBackTo !== undefined ? { rolledBackTo } : {}) };
    const event = { type: 'routing_policy.changed' as const, data };
    if (scope === 'org' && o.events) o.events.append(event); else o.tenant(req).store.events.append(event);
  };
  const at = () => o.clock.now().toISOString();
  const saveOrg = (req: FastifyRequest, next: (was: RoutingPolicyRecord, who: string) => RoutingPolicyRecord, change: Change, rolledBackTo?: number): RoutingPolicyRecord => {
    const who = by(req, false), was = o.settings.getRoutingPolicy(), to = next(was, who);
    o.settings.setRoutingPolicy(to); changed(req, 'org', was, to, change, rolledBackTo);
    return to;
  };
  const saveUser = (req: FastifyRequest, next: (was: RoutingPolicyRecord, who: string) => RoutingPolicyRecord, change: Change, rolledBackTo?: number): RoutingPolicyRecord => {
    const { store } = o.tenant(req), who = by(req, true);
    return store.tx(() => {
      const was = store.settings.getRoutingPolicy(), to = next(was, who);
      store.settings.setRoutingPolicy(to); changed(req, 'user', was, to, change, rolledBackTo);
      return to;
    });
  };
  const back = (was: RoutingPolicyRecord, version: number, who: string) => {
    const to = rolledBack(was, version, at(), who);
    if (!to) throw new HttpError(404, `version ${version} is not kept (kept: ${was.history.map((h) => h.version).join(', ') || 'none'})`);
    return to;
  };

  app.get('/api/routing-policy', async (req) => ({ org: o.settings.getRoutingPolicy(), user: o.tenant(req).store.settings.getRoutingPolicy() }));
  app.get('/api/routing-policy/dry-run', async (req): Promise<PolicyDryRun> => {
    const q = parseWith(dryRunQuery, req.query), { store } = o.tenant(req);
    const labels = (q.labels ?? '').split(',').map((l) => l.trim()).filter(Boolean), job = jobRuleOf(q.routingPolicy);
    const work = { title: q.title ?? '', ...(q.body !== undefined ? { body: q.body } : {}), labels, ...(q.repo ? { repo: q.repo } : {}), research: q.kind === 'research', proposal: q.kind === 'proposal', tend: q.kind === 'tend' };
    const s = modelRoutingOf(store.settings.getModelRouting()), executor = q.executor ?? s.executors[0] ?? 'claude';
    const route = q.model ? undefined : modelRouteOf(s, work, executor);
    const effective = effectivePolicy({ org: o.settings.getRoutingPolicy(), user: store.settings.getRoutingPolicy(), userId: signedInOf(req)?.userId ?? '', work: { ...(q.repo ? { repo: q.repo } : {}), labels, ...(job ? { job } : {}) }, now: o.clock.now() });
    const outcome = policyChoice(effective, { executor, model: q.model ?? route?.model ?? '', models: { efficient: s.cheap.model, frontier: s.strong.model }, ...(route ? { choice: route.choice } : {}), ...(q.model ? { itemModel: q.model } : {}) });
    return { effective, ...(route ? { modelRoute: route } : {}), ...(outcome ? { outcome } : {}) };
  });
  app.post('/ui/api/routing-policy/org', o.instance, async (req) => {
    const { rules } = parseWith(orgRulesBody, req.body);
    return saveOrg(req, (was, who) => savedPolicy(was, { rules, overrides: was.overrides }, at(), who), 'rules');
  });
  app.post('/ui/api/routing-policy/user', o.admin, async (req) => {
    const { rules } = parseWith(userRulesBody, req.body);
    return saveUser(req, (was, who) => savedPolicy(was, { rules, overrides: [] }, at(), who), 'rules');
  });
  app.post('/ui/api/routing-policy/overrides', o.instance, async (req) => {
    const body = parseWith(OVERRIDE_BODY, req.body);
    if (Date.parse(body.expires) <= o.clock.now().getTime()) throw new HttpError(400, 'expires: an override expires in the future');
    return saveOrg(req, (was, who) => savedPolicy(was, { rules: was.rules, overrides: [...was.overrides.filter((x) => x.name !== body.name), { ...body, by: who, at: at() }] }, at(), who), 'override_granted');
  });
  app.post('/ui/api/routing-policy/overrides/remove', o.instance, async (req) => {
    const { name } = parseWith(removeBody, req.body);
    if (!o.settings.getRoutingPolicy().overrides.some((x) => x.name === name)) throw new HttpError(404, `no override ${name}`);
    return saveOrg(req, (was, who) => savedPolicy(was, { rules: was.rules, overrides: was.overrides.filter((x) => x.name !== name) }, at(), who), 'override_removed');
  });
  app.post('/ui/api/routing-policy/org/rollback', o.instance, async (req) => {
    const { version } = parseWith(rollbackBody, req.body);
    return saveOrg(req, (was, who) => back(was, version, who), 'rolled_back', version);
  });
  app.post('/ui/api/routing-policy/user/rollback', o.admin, async (req) => {
    const { version } = parseWith(rollbackBody, req.body);
    return saveUser(req, (was, who) => back(was, version, who), 'rolled_back', version);
  });
}
