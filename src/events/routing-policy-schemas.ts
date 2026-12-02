// The routing policy's events and the decision a job keeps (issue #3020, design.md "Routing policy"). Part of
// EVENT_SCHEMAS (schemas.ts); the decision is part of a job's spec (parts.ts).
import { z } from 'zod';
import { EFFORTS, GUARDRAILS, POLICY_LAYERS, PREFERENCES, SPEEDS } from '../domain/routing-policy.ts';

const strict = z.strictObject;
const fired = strict({ layer: z.enum(POLICY_LAYERS), rule: z.string(), kind: z.enum(['guardrail', 'preference', 'override']) });
const advisory = <T extends readonly [string, ...string[]]>(values: T) => strict({ value: z.enum(values), applied: z.boolean(), why: z.string() });

/** What the routing policy decided for a job at intake: `spec.routingPolicy`. */
export const policyDecision = strict({
  model: z.string(), effort: advisory(EFFORTS).optional(), speed: advisory(SPEEDS).optional(),
  budget: strict({ jobTokens: z.number(), jobCostUsd: z.number() }), why: z.array(z.string()), fired: z.array(fired),
  versions: strict({ org: z.number(), user: z.number() }),
});

const rule = strict({
  name: z.string(), layer: z.enum(['org', 'project', 'user']), on: z.boolean(), match: strict({ repo: z.string().optional(), label: z.string().optional() }),
  guard: GUARDRAILS.optional(), prefer: PREFERENCES.optional(),
});
const override = strict({ name: z.string(), user: z.string().optional(), repo: z.string().optional(), widen: GUARDRAILS, reason: z.string(), expires: z.string(), by: z.string(), at: z.string() });
const layers = strict({ rules: z.array(rule), overrides: z.array(override) });

export const ROUTING_POLICY_EVENT_SCHEMAS = {
  'routing_policy.changed': strict({
    scope: z.enum(['org', 'user']), version: z.number().int(), from: layers, to: layers, by: z.string(),
    change: z.enum(['rules', 'override_granted', 'override_removed', 'rolled_back']), rolledBackTo: z.number().int().optional(),
  }),
};
