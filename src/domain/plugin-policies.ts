// The policy hook (issue #3176 part 19, design.md "The policy hook"): the `policy` plugin role. While the `policyHook`
// security control is on for the work, the hopper asks each policy instance at a **decision point** — a peer job's act on
// another job (`a2a`), a job's call to an MCP server through the relay (`mcp-relay`) — to permit or forbid the act, after its
// own checks. A policy only forbids more: it never lets what the hopper refuses. The request has Cedar's shape (principal,
// action, resource, context), so a Cedar or Dogwood engine in a plugin maps it one to one; the hopper needs no engine. Pure.
import { z } from 'zod';
import type { TrustLevel } from './trust-stamp.ts';

/** The decision points a policy decides. Later points are added here, with their caller. */
export const POLICY_POINTS = ['a2a', 'mcp-relay'] as const;
export type PolicyPoint = typeof POLICY_POINTS[number];

/** A principal or a resource: a job (its id, verified trust level — `none`: its stamp does not verify —, repository and machine), or an MCP server by its registry name. */
export interface PolicyEntity { type: 'Job' | 'McpServer'; id: string; trustLevel?: TrustLevel | 'none'; repo?: string; machine?: string }

/**
 * What a policy is asked. `action`: at `a2a`, `session_send`, `park` or `pick-up`; at `mcp-relay`, `mcp.call`. `context`: at
 * `a2a` session_send, `wake`; at `mcp-relay`, `httpMethod`, and `method` (the JSON-RPC method, `batch` for a batch) and `tool`
 * (the tool of a `tools/call`) when the message says them.
 */
export interface PolicyRequest { point: PolicyPoint; principal: PolicyEntity; action: string; resource: PolicyEntity; context: Record<string, string | number | boolean> }

/** What a policy answers. `reason`: why, for the job's refusal and the record; at most 200 characters. */
export interface PolicyDecision { decision: 'permit' | 'forbid'; reason?: string }

/** The port of the `policy` role. A throw: it cannot decide now, and the act is forbidden (fails closed). */
export interface Policy {
  name: string;
  /** The points it decides. Absent: all. A point it does not name is not given to it. */
  points?: readonly PolicyPoint[];
  decide(request: PolicyRequest): Promise<PolicyDecision>;
}

export const POLICY_REASON_MAX = 200;
const POLICY_DECISION = z.strictObject({ decision: z.enum(['permit', 'forbid']), reason: z.string().max(POLICY_REASON_MAX).optional() });

/** Why `d` is no policy decision within bounds; undefined: it is one. */
export function policyDecisionProblem(d: unknown): string | undefined {
  if (typeof d !== 'object' || d === null) return 'no policy decision';
  const r = POLICY_DECISION.safeParse(d);
  if (r.success) return undefined;
  const i = r.error.issues[0]!;
  return `no policy decision: ${`${i.path.join('.')} ${i.message}`.trim()}`;
}

/** Whether instance `p` decides `point`. */
export const decides = (p: Policy, point: PolicyPoint): boolean => p.points === undefined || p.points.includes(point);

/** The hook's answer: permit, or forbid with the instance that did (absent: no instance could decide) and why. */
export type PolicyOutcome = { permit: true } | { permit: false; policy?: string; reason: string };

/** The context of an MCP message (`mcp-relay`): the JSON-RPC method, `batch` for a batch, and the tool of a `tools/call`. */
export function mcpCallContext(httpMethod: string, body: Uint8Array | undefined): Record<string, string> {
  const out: Record<string, string> = { httpMethod };
  if (!body) return out;
  let msg: unknown;
  try { msg = JSON.parse(Buffer.from(body).toString('utf8')); } catch { return out; }
  if (Array.isArray(msg)) return { ...out, method: 'batch' };
  const m = msg as { method?: unknown; params?: { name?: unknown } } | null;
  if (typeof m?.method !== 'string') return out;
  return { ...out, method: m.method, ...(m.method === 'tools/call' && typeof m.params?.name === 'string' ? { tool: m.params.name } : {}) };
}
