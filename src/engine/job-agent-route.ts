// The `job` caller of the agent routes at intake (issue #3329 part 4, design.md "Agent routes, part 4"): for an item that
// names no model of its own, on an executor model routing routes (its agent takes the models' names), each model choice's
// routed agent, inside the guardrails of the routing policy that holds for the item. Their models take the place of model
// routing's two models; the routing policy's preferences still win over them, as over model routing's.
import { jobAgentRoutes, jobRoutedModels, jobRouteOf, type AgentRouteTier, type JobAgentRoute, type PickedRoute } from '../domain/agent-routes.ts';
import { modelRoutingOf, type ModelRoute } from '../domain/model-routing.ts';
import type { SourceItem } from '../domain/ports.ts';
import type { PolicyDecision } from '../domain/routing-policy.ts';
import type { EngineContext } from './context.ts';
import { policyOf, type JobRouted } from './routing-policy.ts';

/** What the routes give the item's new job; `picks` absent: the job takes no route (its item names its model, or its executor is not routed). */
export interface JobRouting extends JobRouted { picks?: Record<AgentRouteTier, PickedRoute> }

const message = (e: unknown): string => (e instanceof Error ? e.message : String(e));

export function jobRoutingFor(c: Pick<EngineContext, 'store' | 'clock' | 'routingPolicy'>, item: Pick<SourceItem, 'model' | 'repo' | 'labels' | 'routingPolicy'>, executor: string): JobRouting {
  const routing = modelRoutingOf(c.store.settings.getModelRouting());
  if (item.model || !routing.executors.includes(executor)) return { routing };
  let picks: Record<AgentRouteTier, PickedRoute>;
  try {
    picks = jobAgentRoutes(c.store.agentRoutes.list(), policyOf(c, item).guard);
  } catch (e) {
    console.warn(`hopper: the agent routes of a job could not be read: ${message(e)}`);
    return { routing };
  }
  return { routing: jobRoutedModels(routing, picks), model: picks.strong.agent.model, picks };
}

/** Which entry picked the job's agent: the route of the model choice it starts on (model routing's, else its strategy's side), `strong` with none. */
export function agentRouteOf(r: JobRouting, modelRoute: ModelRoute | undefined, decided: PolicyDecision | undefined): JobAgentRoute | undefined {
  if (!r.picks) return undefined;
  const side = decided?.strategy?.side;
  return jobRouteOf(r.picks, modelRoute?.choice ?? (side ? (side === 'efficient' ? 'cheap' : 'strong') : undefined));
}
