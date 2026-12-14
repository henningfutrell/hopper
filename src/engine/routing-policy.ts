// The routing policy at intake (issue #3020, design.md "Routing policy"): after model routing chose the job's model choice and
// model, the policy that holds for this user and this work — the instance's org and project layers and overrides, the
// user's layer, the job's labels — takes the strategy its preferences name (part 3), keeps the model within its
// guardrails, takes its preferences, records a sampled shadow run, or refuses the job. Before each turn of a job whose strategy
// chooses at each turn (`stage`, part 4), the turn's model from what the turn before showed, recorded (`job.turn_routed`); for a
// job sampled for a `stage` shadow run (part 9), the model it would have chosen, recorded with `shadow` and not applied.
import type { SourceItem } from '../domain/ports.ts';
import type { Job, JobSpec } from '../domain/types.ts';
import { modelRoutingOf, routeAs, type ModelRoute, type ModelRoutingSettings } from '../domain/model-routing.ts';
import { effectivePolicy, policyChoice, type EffectivePolicy, type PolicyDecision, type PolicyOutcome } from '../domain/routing-policy.ts';
import type { SpendCap } from '../domain/routing-budgets.ts';
import type { EarlierChoice } from '../domain/routing-strategies.ts';
import { stageStep, type StageStep, type TurnSignals } from '../domain/routing-stage.ts';
import type { EngineContext } from './context.ts';

/** The item's job before this one, as a strategy reads it: its status, the model side it ran on, whether its item escalated. */
function earlierChoice(j: Job): EarlierChoice {
  const p = j.spec.routingPolicy?.strategy, route = j.spec.modelRoute;
  const side = p?.side ?? (route ? (route.choice === 'cheap' ? 'efficient' : 'frontier') : undefined);
  return { jobId: j.id, status: j.status, ...(side ? { side } : {}), ...(p?.escalated ? { escalated: true } : {}) };
}

/** What the `job` agent routes give a job at intake (issue #3329 part 4, `src/engine/job-agent-route.ts`). */
export interface JobRouted { routing: ModelRoutingSettings; model?: string | undefined }

/** The policy that holds for the item's new job: its layers, its labels and its own rule. */
export const policyOf = (c: Pick<EngineContext, 'store' | 'clock' | 'routingPolicy'>, item: Pick<SourceItem, 'repo' | 'labels' | 'routingPolicy'>): EffectivePolicy => effectivePolicy({
  org: c.routingPolicy.org(), user: c.store.settings.getRoutingPolicy(), userId: c.routingPolicy.userId, now: c.clock.now(),
  work: { ...(item.repo !== undefined ? { repo: item.repo } : {}), labels: item.labels, ...(item.routingPolicy ? { job: item.routingPolicy } : {}) },
});

/**
 * The policy's choice for the item's new job, or its refusal; undefined: no rule fired, nothing changes. `earlier`: the item's
 * job before it. `routed`: what the `job` agent routes give the job (issue #3329 part 4): model routing's settings with their
 * two models, and the model of a job model routing did not route; absent, model routing's settings as kept.
 */
export function policyFor(c: Pick<EngineContext, 'store' | 'clock' | 'routingPolicy' | 'executors'>, item: Pick<SourceItem, 'key' | 'repo' | 'labels' | 'model' | 'routingPolicy'>, spec: Pick<JobSpec, 'executor'>, route: ModelRoute | undefined, earlier?: Job, routed?: JobRouted): PolicyOutcome | undefined {
  const policy = policyOf(c, item);
  const s = routed?.routing ?? modelRoutingOf(c.store.settings.getModelRouting());
  return policyChoice(policy, {
    executor: spec.executor, model: item.model || route?.model || routed?.model || '', models: { efficient: s.cheap.model, frontier: s.strong.model }, ...(route ? { choice: route.choice } : {}),
    ...(item.model ? { itemModel: item.model } : {}), ...(route?.escalated ? { escalatedBy: route.escalated.jobId } : {}), ...(earlier ? { earlier: earlierChoice(earlier) } : {}), sample: item.key,
    points: c.executors.get(spec.executor)?.modelPoints ?? ['start'],
  });
}

/**
 * Model routing's route with the choice the policy's strategy took (part 3), so its budget, its escalation on a stall and its
 * record follow the model the job starts on; the route as it was when no strategy changed the choice.
 */
export function strategyRoute(c: Pick<EngineContext, 'store'>, route: ModelRoute | undefined, decided: PolicyDecision | undefined, repo: string | undefined, earlierId: string | undefined, routing?: ModelRoutingSettings): ModelRoute | undefined {
  const st = decided?.strategy;
  if (!route || !st?.side) return route;
  const after = st.escalated && !route.escalated ? earlierId : undefined;
  return routeAs(routing ?? modelRoutingOf(c.store.settings.getModelRouting()), route, st.side === 'efficient' ? 'cheap' : 'strong', `Strategy ${st.name}: ${st.why}`, repo, after);
}

/**
 * The day and month caps the routing policy holds each waiting job under now (part 5): the current policy's, not its decision's
 * at intake, so a cap an admin raises lets the job start. Reads each record once; none while no rule is saved.
 */
export function spendCapsFor(c: Pick<EngineContext, 'store' | 'clock' | 'routingPolicy'>, jobs: readonly Pick<Job, 'id' | 'source'>[]): Map<string, SpendCap[]> {
  const org = c.routingPolicy?.org(), user = c.store.settings.getRoutingPolicy(), now = c.clock.now();
  if (!org?.rules.length && !user.rules.length) return new Map();
  return new Map(jobs.map((j) => {
    const repo = j.source?.repo, work = { ...(repo !== undefined ? { repo } : {}), labels: j.source?.labels ?? [] };
    return [j.id, effectivePolicy({ ...(org ? { org } : {}), user, userId: c.routingPolicy?.userId ?? '', now, work }).guard.spend];
  }));
}

/** The caps a job's policy decision adds: each the lower of the two, a 0 none. */
export const policyCaps = <T extends { jobTokens: number; jobCostUsd: number }>(caps: T, spec: Pick<JobSpec, 'routingPolicy'>): T => {
  const b = spec.routingPolicy?.budget, low = (a: number, p = 0) => (p > 0 && (a === 0 || p < a) ? p : a);
  return b ? { ...caps, jobTokens: low(caps.jobTokens, b.jobTokens), jobCostUsd: low(caps.jobCostUsd, b.jobCostUsd) } : caps;
};

/**
 * The model of a job's next turn (part 4), when its decision's strategy chooses at each turn and the job takes it: the stage
 * strategy's step from the turn before's signals and the job's last `job.turn_routed`, recorded as a new one. Undefined: the
 * job keeps its model: so for a `stage` shadow run, whose step is recorded with `shadow` only.
 */
export function turnModelFor(c: Pick<EngineContext, 'store'>, jobId: string, signals: TurnSignals): string | undefined {
  const d = c.store.jobs.get(jobId)?.spec.routingPolicy, st = d?.strategy;
  const run = st?.name === 'stage' && st.turn?.applied && st.stage ? st : undefined;
  // A `stage` shadow run per turn (part 9): the same step, recorded with `shadow`, never applied.
  const sh = !run && d?.shadow?.strategy === 'stage' && d.shadow.turn?.applied && d.shadow.stage ? d.shadow : undefined;
  const at = run ?? sh;
  if (!at?.stage) return undefined;
  const { models, ...knobs } = at.stage;
  const last = c.store.events.recent(1, ['job.turn_routed'], jobId)[0]?.data as StageStep | undefined;
  const step = stageStep({ turn: (last?.turn ?? 1) + 1, side: last?.side ?? at.side ?? 'efficient', errorTurns: last?.errorTurns ?? 0, signals, knobs, models });
  c.store.events.append({ type: 'job.turn_routed', jobId, data: { ...step, signals, ...(sh ? { shadow: true } : {}) } });
  return run ? step.model : undefined;
}
