// The routing policy's guardrails for a routed agent call (issues #3020, #3329, design.md "Agent routes"): the org and user
// layers, and the project layer of the call's repository, as a job of that repository with no labels would have them. A
// supporting call has no job layer of its own: a call made for a job is held to the layers its repository's jobs are.
import type { AgentCallScope } from '../domain/agent-calls.ts';
import { effectivePolicy, type EffectiveGuard, type RoutingPolicyRecord } from '../domain/routing-policy.ts';

export interface RouteGuardOptions {
  org?: (() => RoutingPolicyRecord | undefined) | undefined;
  user: () => RoutingPolicyRecord | undefined;
  userId: string;
  now: () => Date;
}

export function routeGuard(o: RouteGuardOptions): (scope: AgentCallScope) => EffectiveGuard {
  return (scope) => {
    const org = o.org?.(), user = o.user();
    return effectivePolicy({ ...(org ? { org } : {}), ...(user ? { user } : {}), userId: o.userId, now: o.now(), work: { ...(scope.repo ? { repo: scope.repo } : {}), labels: [] } }).guard;
  };
}
