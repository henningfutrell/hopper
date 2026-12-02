// The routing policy at intake (issue #3020, design.md "Routing policy"): after model routing chose the job's tier and
// model, the policy that holds for this user and this work — the instance's org and project layers and overrides, the
// user's layer, the job's labels — keeps the model within its guardrails, takes its preferences, or refuses the job.
import type { SourceItem } from '../domain/ports.ts';
import type { JobSpec } from '../domain/types.ts';
import { modelRoutingOf, type ModelRoute } from '../domain/model-routing.ts';
import { effectivePolicy, policyChoice, type PolicyOutcome } from '../domain/routing-policy.ts';
import type { EngineContext } from './context.ts';

/** The policy's choice for the item's new job, or its refusal; undefined: no rule fired, nothing changes. */
export function policyFor(c: Pick<EngineContext, 'store' | 'clock' | 'routingPolicy'>, item: Pick<SourceItem, 'repo' | 'labels' | 'model'>, spec: Pick<JobSpec, 'executor'>, route: ModelRoute | undefined): PolicyOutcome | undefined {
  const policy = effectivePolicy({
    org: c.routingPolicy.org(), user: c.store.settings.getRoutingPolicy(), userId: c.routingPolicy.userId, now: c.clock.now(),
    work: { ...(item.repo !== undefined ? { repo: item.repo } : {}), labels: item.labels },
  });
  const tiers = modelRoutingOf(c.store.settings.getModelRouting());
  return policyChoice(policy, {
    executor: spec.executor, model: item.model || route?.model || '', tiers: { efficient: tiers.cheap.model, frontier: tiers.strong.model },
    ...(route ? { tier: route.choice === 'cheap' ? 'efficient' as const : 'frontier' as const } : {}),
  });
}

/** The caps a job's policy decision adds: each the lower of the two, a 0 none. */
export const policyCaps = <T extends { jobTokens: number; jobCostUsd: number }>(caps: T, spec: Pick<JobSpec, 'routingPolicy'>): T => {
  const b = spec.routingPolicy?.budget, low = (a: number, p = 0) => (p > 0 && (a === 0 || p < a) ? p : a);
  return b ? { ...caps, jobTokens: low(caps.jobTokens, b.jobTokens), jobCostUsd: low(caps.jobCostUsd, b.jobCostUsd) } : caps;
};
