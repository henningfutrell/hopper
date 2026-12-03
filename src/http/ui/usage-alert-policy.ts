// The usage alert rules in the policy layers (issue #3023 part 25, design.md "Usage alerts"): GET /api/usage-alerts/policy
// shows the org layer (the hopper's rules, the actions a rule may take, the overrides) and the rules that apply to the
// user's jobs, each with its layer. Only the instance admin saves the org layer and grants and removes an override, never
// with an API token: an agent or an API token can add the user's own rules, never turn an org rule off. Each change is a
// `usage_alert.policy_changed` event, the audit row, in the instance's events.
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import type { Clock, InstanceEvents, InstanceSettingsRepository } from '../../domain/ports.ts';
import { alertPolicyProblem, effectiveAlertRuleLayers, type EffectiveAlertRule, type UsageAlertPolicy } from '../../domain/usage-alert-policy.ts';
import { USAGE_ALERT_ACTIONS } from '../../domain/usage-alert-runaway.ts';
import { USAGE_ALERT_RULE } from '../../events/usage-alert-schemas.ts';
import { HttpError, parseWith } from '../errors.ts';
import type { Operation } from '../openapi-operation.ts';
import { signedInOf, userIdOf, type TenantParts } from '../tenants.ts';
import { personOf } from './sessions.ts';

type Guard = { onRequest: (req: FastifyRequest, reply: FastifyReply) => Promise<unknown> };
type Change = 'rules' | 'override_granted' | 'override_removed';

const text = z.string().trim().min(1).max(200);
export const usageAlertPolicyBody = z.strictObject({ rules: z.array(USAGE_ALERT_RULE), actions: z.array(z.enum(USAGE_ALERT_ACTIONS)).min(1) });
export const usageAlertOverrideBody = z.strictObject({ name: text, rule: text, user: text, reason: text, expires: z.iso.datetime() });
const removeBody = z.strictObject({ name: text });

const ADMIN = 'Only the instance admin, never with an API token.';
export const USAGE_ALERT_POLICY_OPERATIONS: Operation[] = [
  { method: 'get', path: '/api/usage-alerts/policy', tag: 'Machines and usage', summary: 'The usage alert policy layers', description: 'Issue #3023 part 25: `org`, the org layer — `rules` (usage alert rules, as `GET /api/usage-alerts/rules` describes them, each id starting with `org-`; an org rule scoped to a repository is the project layer), `actions` (what a rule may do: `notify` always, `park`, `hold`; a rule with another action notifies only) and `overrides` (each an admin\'s turn-off of one org rule for one user: `name`, `rule`, `user`, `reason`, `expires`, `by`, `at`) —, and `effective`, the rules that apply to this user\'s jobs, org first: each `{ layer, rule }`, with `override` (the override that turns it off), `actionCapped` (the action the org does not allow) or `shadowed` (a user rule with an org rule\'s id, which does not apply). A user\'s own rules add rules; they never turn an org rule off.', returns: '`{ org: UsageAlertPolicy, effective: EffectiveAlertRule[] }`' },
  { method: 'post', path: '/ui/api/usage-alerts/policy', tag: 'Machines and usage', summary: 'Save the org usage alert rules', description: `${ADMIN} \`rules\`: the whole list of org rules, at most 50, each id once and starting with \`org-\`; \`actions\`: the actions a rule may take, \`notify\` among them; an org rule's own action must be one. The overrides stay; one whose rule is gone is refused. \`usage_alert.policy_changed\` (\`rules\`). Applies from each user's next checkpoint or pass.`, role: 'admin', body: usageAlertPolicyBody, returns: '`UsageAlertPolicy`', errors: [400, 403] },
  { method: 'post', path: '/ui/api/usage-alerts/policy/overrides', tag: 'Machines and usage', summary: 'Grant a usage alert override', description: `${ADMIN} \`name\`, \`rule\` (an org rule's id), \`user\` (a user id), \`reason\` and \`expires\` (an ISO time in the future): the org rule is off for that user's jobs until then, and its open alerts clear. A name given again replaces that override. \`usage_alert.policy_changed\` (\`override_granted\`).`, role: 'admin', body: usageAlertOverrideBody, returns: '`UsageAlertPolicy`', errors: [400, 403] },
  { method: 'post', path: '/ui/api/usage-alerts/policy/overrides/remove', tag: 'Machines and usage', summary: 'Remove a usage alert override', description: `${ADMIN} \`name\`. \`usage_alert.policy_changed\` (\`override_removed\`).`, role: 'admin', body: removeBody, returns: '`UsageAlertPolicy`', errors: [400, 403, 404] },
];

type OrgSettings = Pick<InstanceSettingsRepository, 'getUsageAlertPolicy' | 'setUsageAlertPolicy'>;

export function registerUsageAlertPolicyRoutes(app: FastifyInstance, o: {
  instance: Guard; tenant: (req: FastifyRequest) => TenantParts; settings: OrgSettings; events?: Pick<InstanceEvents, 'append'>; clock: Clock;
}): void {
  const by = (req: FastifyRequest): string => {
    const s = signedInOf(req);
    if (!s) throw new HttpError(401, 'sign in to change the usage alert policy');
    if (s.kind === 'api') throw new HttpError(403, 'an API token cannot change the org usage alert rules or grant an override: agents and API tokens can only add rules of the user\'s own');
    return personOf(s);
  };
  const save = (req: FastifyRequest, next: (was: UsageAlertPolicy, who: string) => UsageAlertPolicy, change: Change): UsageAlertPolicy => {
    const who = by(req), was = o.settings.getUsageAlertPolicy(), to = next(was, who);
    const problem = alertPolicyProblem(to);
    if (problem) throw new HttpError(400, problem);
    o.settings.setUsageAlertPolicy(to);
    const event = { type: 'usage_alert.policy_changed' as const, data: { from: was, to, by: who, change } };
    if (o.events) o.events.append(event); else o.tenant(req).store.events.append(event);
    return to;
  };

  app.get('/api/usage-alerts/policy', async (req): Promise<{ org: UsageAlertPolicy; effective: EffectiveAlertRule[] }> => {
    const org = o.settings.getUsageAlertPolicy(), { store } = o.tenant(req);
    return { org, effective: effectiveAlertRuleLayers({ org, user: store.settings.getUsageAlerts(), userId: userIdOf(req) ?? '', now: o.clock.now() }) };
  });
  app.post('/ui/api/usage-alerts/policy', o.instance, async (req) => {
    const b = parseWith(usageAlertPolicyBody, req.body) as Pick<UsageAlertPolicy, 'rules' | 'actions'>;
    return save(req, (was) => ({ rules: b.rules, actions: b.actions, overrides: was.overrides }), 'rules');
  });
  app.post('/ui/api/usage-alerts/policy/overrides', o.instance, async (req) => {
    const b = parseWith(usageAlertOverrideBody, req.body), at = o.clock.now();
    if (Date.parse(b.expires) <= at.getTime()) throw new HttpError(400, 'expires: an override expires in the future');
    return save(req, (was, who) => ({ ...was, overrides: [...was.overrides.filter((x) => x.name !== b.name), { ...b, by: who, at: at.toISOString() }] }), 'override_granted');
  });
  app.post('/ui/api/usage-alerts/policy/overrides/remove', o.instance, async (req) => {
    const { name } = parseWith(removeBody, req.body);
    if (!o.settings.getUsageAlertPolicy().overrides.some((x) => x.name === name)) throw new HttpError(404, `no usage alert override ${name}`);
    return save(req, (was) => ({ ...was, overrides: was.overrides.filter((x) => x.name !== name) }), 'override_removed');
  });
}
