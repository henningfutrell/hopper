// The policy hook at a running job's act (issue #3176 part 19, design.md "The policy hook"): while the `policyHook` security
// control is on, the caller asks the policy plugins (`TenantParts.host.decidePolicy`) after the hopper's own checks. A forbid
// is the job's refusal, recorded on the job as `job.policy_forbidden` — once per job, point, action, resource and context
// while the hopper runs, at most 50 times for one job, so an agent that tries again does not flood its timeline.
import type { PolicyEntity, PolicyRequest } from '../domain/plugin-policies.ts';
import type { Job } from '../domain/types.ts';
import type { TenantParts } from './tenants.ts';

/** The most forbids recorded for one job, and the most jobs remembered. */
const PER_JOB = 50, JOBS = 1000;
const recorded = new Map<string, Set<string>>();

/** Whether this forbid is new for `jobId`, and room is left to record it. */
function fresh(jobId: string, key: string): boolean {
  let seen = recorded.get(jobId);
  if (!seen) {
    if (recorded.size >= JOBS) recorded.delete(recorded.keys().next().value!);
    seen = new Set();
    recorded.set(jobId, seen);
  }
  if (seen.has(key) || seen.size >= PER_JOB) return false;
  seen.add(key);
  return true;
}

/** A job as a policy reads it: its id, verified trust level, repository and machine. */
export function jobEntity(t: TenantParts, job: Job): PolicyEntity {
  const repo = job.source?.repo?.toLowerCase(), machine = job.resumeOn ?? job.spec.machineId;
  return { type: 'Job', id: job.id, trustLevel: t.store.jobs.trustLevel(job) ?? 'none', ...(repo ? { repo } : {}), ...(machine ? { machine } : {}) };
}

/** Why the policy hook forbids `request` of job `callerId`, recorded on it; undefined: the policies permit it. */
export async function policyRefusal(t: TenantParts, callerId: string, request: PolicyRequest): Promise<string | undefined> {
  const out = await t.host.decidePolicy(request);
  if (out.permit) return undefined;
  const data = { point: request.point, action: request.action, resource: request.resource.id, ...(out.policy ? { policy: out.policy } : {}), reason: out.reason };
  if (fresh(callerId, JSON.stringify([data, request.context]))) t.store.events.append({ type: 'job.policy_forbidden', jobId: callerId, data });
  return `the policy hook forbids it: ${out.reason}`;
}
