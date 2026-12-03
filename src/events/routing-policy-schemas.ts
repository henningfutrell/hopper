// The routing policy's events and the decision a job keeps (issue #3020, design.md "Routing policy"). Part of
// EVENT_SCHEMAS (schemas.ts); the decision is part of a job's spec (parts.ts).
import { z } from 'zod';
import { EFFORTS, GUARDRAILS, POLICY_LAYERS, PREFERENCES, SPEEDS } from '../domain/routing-policy.ts';
import { STRATEGY_NAMES, STRATEGY_POINTS } from '../domain/routing-strategies.ts';
import { SENSITIVITIES, STAGE_SIGNALS } from '../domain/routing-stage.ts';

const strict = z.strictObject;
const fired = strict({ layer: z.enum(POLICY_LAYERS), rule: z.string(), kind: z.enum(['guardrail', 'preference', 'override']) });
const side = z.enum(['efficient', 'frontier']);
const sides = strict({ efficient: z.string(), frontier: z.string() });
const stage = strict({ sensitivity: z.enum(SENSITIVITIES), confidence: z.number(), priceRatio: z.number(), imageFrontier: z.boolean(), models: sides });
const advisory =<T extends readonly [string, ...string[]]>(values: T) => strict({ value: z.enum(values), applied: z.boolean(), why: z.string() });

/** What the routing policy decided for a job at intake: `spec.routingPolicy`. */
export const policyDecision = strict({
  model: z.string(), models: sides.optional(), effort: advisory(EFFORTS).optional(), speed: advisory(SPEEDS).optional(),
  budget: strict({ jobTokens: z.number(), jobCostUsd: z.number() }), why: z.array(z.string()), fired: z.array(fired),
  versions: strict({ org: z.number(), user: z.number() }),
  // part 5: the day and month caps that held at intake
  spend: z.array(strict({ layer: z.enum(['org', 'project', 'user']), rule: z.string(), scope: z.enum(['user', 'project']), repo: z.string().optional(),
    period: z.enum(['day', 'month']), unit: z.enum(['tokens', 'USD']), limit: z.number() })).optional(),
  // part 3: the strategy a preference named, and a sampled shadow run's choice
  strategy: strict({ name: z.enum(STRATEGY_NAMES), side: side.optional(), escalated: z.literal(true).optional(), needs: z.array(z.enum(STRATEGY_POINTS)), applied: z.boolean(), why: z.string(),
    // part 4: a strategy that chooses at each turn
    turn: strict({ applied: z.boolean(), why: z.string() }).optional(), stage: stage.optional() }).optional(),
  shadow: strict({ strategy: z.enum(STRATEGY_NAMES), model: z.string(), side: side.optional(), same: z.boolean(), refused: z.literal(true).optional(), why: z.string(),
    // part 9: a `stage` shadow run per turn
    turn: strict({ applied: z.boolean(), why: z.string() }).optional(), stage: stage.optional() }).optional(),
  // part 8: the usage guardrails that held at intake
  usage: strict({ promptRules: z.boolean(), contentChecks: z.boolean(), retentionDays: z.number().int().optional() }).optional(),
});

const rule = strict({
  name: z.string(), layer: z.enum(['org', 'project', 'user']), on: z.boolean(), match: strict({ repo: z.string().optional(), label: z.string().optional() }),
  guard: GUARDRAILS.optional(), prefer: PREFERENCES.optional(),
});
const override = strict({ name: z.string(), user: z.string().optional(), repo: z.string().optional(), widen: GUARDRAILS, reason: z.string(), expires: z.string(), by: z.string(), at: z.string() });
const layers = strict({ rules: z.array(rule), overrides: z.array(override) });

export const ROUTING_POLICY_EVENT_SCHEMAS = {
  'job.turn_routed': strict({
    turn: z.number().int(), side, model: z.string(), signal: z.enum(STAGE_SIGNALS), confidence: z.number(), errorTurns: z.number().int(), why: z.string(),
    signals: strict({ toolErrors: z.number().int(), compacted: z.boolean(), testsPassed: z.boolean(), image: z.boolean() }),
    shadow: z.literal(true).optional(),
  }),
  'routing_policy.changed': strict({
    scope: z.enum(['org', 'user']), version: z.number().int(), from: layers, to: layers, by: z.string(),
    change: z.enum(['rules', 'override_granted', 'override_removed', 'rolled_back']), rolledBackTo: z.number().int().optional(),
  }),
};
