// The policy role's slots (issue #3176 part 19, design.md "The policy hook"): 0..n policy plugin instances, following the
// plugins config live (issue #356), each named after its instance. None unless the plugins config names one. One that cannot
// run is shown with its reason; never a boot failure. A decision fails closed: while no instance decides the point, or one
// that would cannot run, throws, answers out of bounds or does not answer in `DECIDE_TIMEOUT_MS`, the act is forbidden.
import { decides, policyDecisionProblem, type Policy, type PolicyDecision, type PolicyOutcome, type PolicyRequest } from '../domain/plugin-policies.ts';
import type { InstanceSpec } from '../domain/types.ts';
import type { SlotDeps } from './router-slot.ts';
import { buildOne, followSpecs, type Built } from './source-slots.ts';

/** How long one policy may take to decide: the check is on the act's own path. */
export const DECIDE_TIMEOUT_MS = 5_000;

/** The policies as the plugins config names them now; one no longer named is dropped. */
export function applyPolicySpecs(slot: { built?: Built<Policy>[] }, specs: InstanceSpec[], deps: SlotDeps): Promise<boolean> {
  return followSpecs(slot, specs, {
    label: 'policy', logger: deps.logger,
    build: async (spec) => {
      const b = await buildOne('policy', spec, deps);
      return b.instance ? { ...b, instance: Object.create(b.instance, { name: { value: b.spec.name, enumerable: true } }) as Policy } : b;
    },
  });
}

async function timed(p: Policy, request: PolicyRequest, timeoutMs: number): Promise<PolicyDecision> {
  let timer: NodeJS.Timeout | undefined;
  const late = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(`it did not answer in ${Math.round(timeoutMs / 1000)} s`)), timeoutMs);
    timer.unref();
  });
  try {
    return await Promise.race([p.decide(request), late]);
  } finally {
    clearTimeout(timer);
  }
}

/**
 * `request` through each policy that decides its point, in config order: the first forbid wins. Forbidden too when none
 * decides the point, or one that could cannot run, throws, hangs or answers out of bounds (fails closed).
 */
export async function decideThrough(built: Built<Policy>[], request: PolicyRequest, timeoutMs = DECIDE_TIMEOUT_MS): Promise<PolicyOutcome> {
  let asked = 0;
  for (const b of built) {
    // One that cannot run may have decided any point: fail closed.
    if (!b.instance) return { permit: false, policy: b.spec.name, reason: `policy ${b.spec.name} cannot run: ${b.reason}` };
    if (!decides(b.instance, request.point)) continue;
    asked += 1;
    let d: PolicyDecision;
    try { d = await timed(b.instance, request, timeoutMs); } catch (e) { return { permit: false, policy: b.spec.name, reason: `policy ${b.spec.name} could not decide: ${(e as Error).message}` }; }
    const problem = policyDecisionProblem(d);
    if (problem) return { permit: false, policy: b.spec.name, reason: `policy ${b.spec.name} answered ${problem}` };
    if (d.decision === 'forbid') return { permit: false, policy: b.spec.name, reason: `policy ${b.spec.name} forbids it${d.reason ? `: ${d.reason}` : ''}` };
  }
  if (asked === 0) return { permit: false, reason: `no policy plugin decides the point ${request.point}: an admin adds one in Plugins, or turns the policyHook security control off` };
  return { permit: true };
}
