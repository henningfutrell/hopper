// The routing policy at intake (issue #3020, design.md "Routing policy"): after model routing chose the job's model choice and
// model, the policy that holds for this user and this work — the instance's org and project layers and overrides, the
// user's layer, the job's labels — takes the strategy its preferences name (part 3), keeps the model within its
// guardrails, takes its preferences, records a sampled shadow run, or refuses the job.
import type { SourceItem } from '../domain/ports.ts';
import type { Job, JobSpec } from '../domain/types.ts';
import { modelRoutingOf, routeAs, type ModelRoute } from '../domain/model-routing.ts';
import { effectivePolicy, policyChoice, type PolicyDecision, type PolicyOutcome } from '../domain/routing-policy.ts';
import type { EarlierChoice } from '../domain/routing-strategies.ts';
import type { EngineContext } from './context.ts';

/** The item's job before this one, as a strategy reads it: its status, the model side it ran on, whether its item escalated. */
function earlierChoice(j: Job): EarlierChoice {
  const p = j.spec.routingPolicy?.strategy, route = j.spec.modelRoute;
  const side = p?.side ?? (route ? (route.choice === 'cheap' ? 'efficient' : 'frontier') : undefined);
  return { jobId: j.id, status: j.status, ...(side ? { side } : {}), ...(p?.escalated ? { escalated: true } : {}) };
}

/** The policy's choice for the item's new job, or its refusal; undefined: no rule fired, nothing changes. `earlier`: the item's job before it. */
export function policyFor(c: Pick<EngineContext, 'store' | 'clock' | 'routingPolicy'>, item: Pick<SourceItem, 'key' | 'repo' | 'labels' | 'model'>, spec: Pick<JobSpec, 'executor'>, route: ModelRoute | undefined, earlier?: Job): PolicyOutcome | undefined {
  const policy = effectivePolicy({
    org: c.routingPolicy.org(), user: c.store.settings.getRoutingPolicy(), userId: c.routingPolicy.userId, now: c.clock.now(),
    work: { ...(item.repo !== undefined ? { repo: item.repo } : {}), labels: item.labels },
  });
  const s = modelRoutingOf(c.store.settings.getModelRouting());
  return policyChoice(policy, {
    executor: spec.executor, model: item.model || route?.model || '', models: { efficient: s.cheap.model, frontier: s.strong.model }, ...(route ? { choice: route.choice } : {}),
    ...(item.model ? { itemModel: item.model } : {}), ...(route?.escalated ? { escalatedBy: route.escalated.jobId } : {}), ...(earlier ? { earlier: earlierChoice(earlier) } : {}), sample: item.key,
  });
}

/**
 * Model routing's route with the choice the policy's strategy took (part 3), so its budget, its escalation on a stall and its
 * record follow the model the job starts on; the route as it was when no strategy changed the choice.
 */
export function strategyRoute(c: Pick<EngineContext, 'store'>, route: ModelRoute | undefined, decided: PolicyDecision | undefined, repo: string | undefined, earlierId: string | undefined): ModelRoute | undefined {
  const st = decided?.strategy;
  if (!route || !st?.side) return route;
  const after = st.escalated && !route.escalated ? earlierId : undefined;
  return routeAs(modelRoutingOf(c.store.settings.getModelRouting()), route, st.side === 'efficient' ? 'cheap' : 'strong', `Strategy ${st.name}: ${st.why}`, repo, after);
}

/** The caps a job's policy decision adds: each the lower of the two, a 0 none. */
export const policyCaps = <T extends { jobTokens: number; jobCostUsd: number }>(caps: T, spec: Pick<JobSpec, 'routingPolicy'>): T => {
  const b = spec.routingPolicy?.budget, low = (a: number, p = 0) => (p > 0 && (a === 0 || p < a) ? p : a);
  return b ? { ...caps, jobTokens: low(caps.jobTokens, b.jobTokens), jobCostUsd: low(caps.jobCostUsd, b.jobCostUsd) } : caps;
};
