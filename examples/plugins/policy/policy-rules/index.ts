// A policy: the policy hook asks it to permit or forbid a job's act at a decision point, while the `policyHook` security
// control is on — a peer job's act on another job (`a2a`), a call to an MCP server through the relay (`mcp-relay`). It
// decides after the hopper's own checks, and can only forbid more. A throw, or no answer in 5 s, forbids the act (fails
// closed). The request has Cedar's shape (principal, action, resource, context): a plugin that runs a Cedar or Dogwood
// engine maps it one to one. This one needs no engine: the first of its rules that matches decides, else `otherwise`.
//   policies: [ { name: rules, plugin: policy-rules, options: { rules: [
//     { decision: forbid, point: mcp-relay, tool: delete_file },
//     { decision: forbid, point: a2a, principalBelow: trusted } ] } } ]
import type { PluginDefinition, PolicyDecision, PolicyRequest } from 'hopper/plugin';

const LEVELS = ['none', 'quarantined', 'untrusted', 'screened', 'approved', 'trusted', 'owner'];
interface Rule { decision: 'permit' | 'forbid'; point?: string; action?: string; resource?: string; tool?: string; principalBelow?: string }

const matches = (r: Rule, q: PolicyRequest): boolean =>
  (r.point === undefined || r.point === q.point) && (r.action === undefined || r.action === q.action)
  && (r.resource === undefined || r.resource === q.resource.id) && (r.tool === undefined || r.tool === q.context.tool)
  && (r.principalBelow === undefined || LEVELS.indexOf(q.principal.trustLevel ?? 'none') < LEVELS.indexOf(r.principalBelow));

export default {
  id: 'policy-rules',
  role: 'policy',
  describe: 'Permits or forbids a job\'s act by the first of its rules that matches',
  version: '1.0.0', // the plugin's own version, shown in the UI
  contract: 1, // the plugin contract it is written for (design.md "One plugin model")
  options: (z) => z.object({
    rules: z.array(z.object({
      decision: z.enum(['permit', 'forbid']), point: z.enum(['a2a', 'mcp-relay']).optional(), action: z.string().max(100).optional(),
      resource: z.string().max(200).optional(), tool: z.string().max(200).optional(), principalBelow: z.enum(LEVELS.slice(1) as [string, ...string[]]).optional(),
    })).max(200).default([]),
    otherwise: z.enum(['permit', 'forbid']).default('permit'),
  }),
  async detect() { return { status: 'available' }; },
  create(ctx, options) {
    const rules = options.rules as Rule[], otherwise = options.otherwise as 'permit' | 'forbid';
    return {
      name: ctx.instanceName,
      async decide(request: PolicyRequest): Promise<PolicyDecision> {
        const i = rules.findIndex((r) => matches(r, request));
        return i < 0 ? { decision: otherwise, reason: 'no rule matches' } : { decision: rules[i]!.decision, reason: `rule ${i + 1}` };
      },
    };
  },
} satisfies PluginDefinition<'policy'>;
