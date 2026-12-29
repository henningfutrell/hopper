// Superseded payload schemas, kept so stored events still read and their docs/schemas files stay
// exported. Stored events are never rewritten (design.md "Persisted-state migrations"); each
// entry is exactly the schema that version was written against.
import { z } from 'zod';
import { advice, adviceAction, holdPlan, jobStatus, legacyLanePlan as lanePlan, startPlan } from './parts.ts';

const strict = z.strictObject;
const jevMode = z.enum(['shadow', 'active']);
const routerMode = z.enum(['shadow', 'active']);
const answerTier = z.enum(['opus', 'fable', 'human']);

const jevAdvice = strict({
  action: adviceAction,
  reason: z.string(), jevUsed: z.boolean(), details: z.record(z.string(), z.unknown()),
  source: z.string(), at: z.string(),
});
const jevDivergence = strict({
  jobId: z.string(), advice: jevAdvice.shape.action,
  native: z.enum(['start', 'hold']), withJev: z.enum(['start', 'hold']), note: z.string(),
});

const divergence = strict({
  jobId: z.string(), advice: adviceAction,
  native: z.enum(['start', 'hold']), withAdvice: z.enum(['start', 'hold']), note: z.string(),
});

/** A proposal event's item fields before issue #651. */
const proposalV1 = {
  proposalId: z.string(), version: z.number().int().min(1), priority: z.number().optional(), high: z.boolean().optional(),
  raisedBy: strict({ machineId: z.string(), name: z.string().optional(), laneId: z.string().optional() }).optional(),
};

/** Remote access's settings before issue #968. */
const remoteAccessV1 = strict({ enabled: z.boolean(), domain: z.string().optional(), restartedAt: z.string().optional() });

/** The price book's settings, as `usage_pricing.settings_changed` v1 wrote them. Issue #3499 removed the price book. */
const usdV1 = z.number().min(0).max(100_000), timesV1 = z.number().positive().max(100), nameV1 = z.string().trim().min(1).max(200);
const usagePricingV1 = strict({
  prices: z.array(strict({
    model: nameV1, provider: nameV1.max(60), validFrom: z.iso.date(), input: usdV1, output: usdV1, cacheRead: usdV1, cacheWrite5m: usdV1, cacheWrite1h: usdV1,
    reasoning: usdV1.optional(), fast: timesV1.optional(), flex: timesV1.optional(), batch: timesV1.optional(), region: timesV1.optional(),
  })).max(500),
  accounts: z.array(strict({ account: nameV1, mode: z.enum(['subscription', 'usage-based', 'api-key']), seatFeeUsd: usdV1.optional() })).max(200),
});

/** Types nothing emits any more; their stored events still read. */
export const LEGACY_EVENT_TYPES = ['jev.mode_changed', 'router.mode_changed', 'usage_pricing.settings_changed'] as const;

/** `<type>.v<N>` → the payload schema of that superseded version. */
export const LEGACY_EVENT_SCHEMAS: Readonly<Record<string, z.ZodType>> = {
  'job.prioritized.v1': strict({ advice: jevAdvice, mode: jevMode, statusAtAdvice: jobStatus }),
  'decision.made.v1': strict({
    decisionId: z.string(), trigger: z.string(), jevMode,
    starts: z.array(startPlan), holds: z.array(holdPlan), lanes: z.array(lanePlan), divergences: z.array(jevDivergence),
  }),
  'jev.mode_changed.v1': strict({ from: jevMode, to: jevMode }),
  // Issue #211 removed the router mode.
  'job.prioritized.v2': strict({ advice, mode: routerMode, statusAtAdvice: jobStatus }),
  'decision.made.v2': strict({
    decisionId: z.string(), trigger: z.string(), routerMode,
    starts: z.array(startPlan), holds: z.array(holdPlan), lanes: z.array(lanePlan), divergences: z.array(divergence),
  }),
  'router.mode_changed.v1': strict({ from: routerMode, to: routerMode }),
  // Issue #794: progress is the job's task count, no more a fraction 0..1 of elapsed time.
  'job.progressed.v1': strict({ progress: z.number().min(0).max(1), message: z.string().optional() }),
  'question.escalated.v1': strict({
    questionId: z.string(), target: answerTier, reason: z.string(), text: z.string(), jobId: z.string(),
    goal: z.string().optional(), answerUrl: z.string().optional(),
    notifyCount: z.number().int().optional(), renotify: z.boolean().optional(),
  }),
  'question.answered.v1': strict({ questionId: z.string(), by: answerTier, answer: z.string() }),
  // Issue #651 made a proposal a set of paths: its headline is its TL;DR, no more its goal, and its parts changed.
  'proposal.submitted.v1': strict({ ...proposalV1, goal: z.string().optional(), missing: z.array(z.enum(['goal', 'approach', 'alternatives', 'risks', 'effort', 'context'])) }),
  'proposal.escalated.v1': strict({ ...proposalV1, target: z.string().min(1), reason: z.string(), goal: z.string().optional() }),
  // Issue #968: a provider to pick and its credential, and what the hopper minted, in place of an ngrok authtoken pasted by hand.
  'remote_access.changed.v1': strict({ from: remoteAccessV1, to: remoteAccessV1, authtoken: z.enum(['set', 'removed']).optional(), by: z.string() }),
  // Issue #3499 removed the price book: nothing emits `usage_pricing.settings_changed` any more.
  'usage_pricing.settings_changed.v1': strict({ from: usagePricingV1, to: usagePricingV1, repriced: z.array(strict({ model: z.string(), validFrom: z.string() })).optional(), by: z.string() }),
};
