// A wake-on-change monitor on the deployments to an environment (issue #3175 part 4, design.md "Wake-on-change monitors"):
// GitHub's deployments, `on: deployment <environment>`. Each check reads the newest deployment to the environment and the state
// of its newest status, and makes their fingerprint (monitors.ts `hash`, the hopper's, never a model's). A new deployment, or
// one that moves on (in progress, succeeded, failed, inactive), wakes the job once; a deployment that waits in the queue only
// moves the mark. Pure.
import { hash, type MonitorMark, type MonitorOutcome } from './monitors.ts';

/**
 * The deployments to an environment a monitor reads, as the job's source reads them; `not_found`: the repository is gone.
 * `deployment` absent: no deployment to the environment yet. `status` absent: the deployment has no status yet.
 */
export interface MonitoredDeployment {
  url: string;
  state: 'found' | 'not_found';
  /** The newest deployment: its id, its commit, and the state of its newest status as GitHub tells it (`queued`, `in_progress`, `success`, …). */
  deployment?: { id: number; sha: string; status?: string };
}

/** What a check observed: the newest deployment (0: none), its commit (empty: none), and its newest status (`none`: none yet). */
export interface DeploymentObserved {
  deployment: number;
  sha: string;
  status: string;
}

export const isDeploymentObserved = (o: object | undefined): o is DeploymentObserved => o !== undefined && 'deployment' in o;

/** What `d` shows, as a monitor observes it; undefined when the repository is gone. */
export function observeDeployment(d: MonitoredDeployment): DeploymentObserved | undefined {
  if (d.state === 'not_found') return undefined;
  return { deployment: d.deployment?.id ?? 0, sha: d.deployment?.sha ?? '', status: d.deployment?.status ?? 'none' };
}

/** The fingerprint of `o`: a hash of its fields in a fixed order. */
export function deploymentFingerprintOf(o: DeploymentObserved): string {
  return hash([o.deployment, o.sha, o.status]);
}

/** A status that waits to start: no change the job hears of. */
const WAITS = new Set(['none', 'queued', 'pending']);
const STATUS_SAYS: Record<string, string> = { in_progress: 'is in progress', success: 'succeeded', failure: 'failed', error: 'failed with an error', inactive: 'is inactive' };
const says = (status: string): string => STATUS_SAYS[status] ?? `is ${status.replace(/_/g, ' ')}`;

/**
 * The meaningful changes from `was` to `now`: a new deployment started, or the deployment moved on to a status that does not wait
 * (in progress, succeeded, failed, inactive). None: a deployment that waits in the queue, or no mark before it.
 */
export function deploymentChanges(was: DeploymentObserved | undefined, now: DeploymentObserved): string[] {
  if (!was || now.deployment === 0) return [];
  const at = now.sha.slice(0, 7);
  if (now.deployment !== was.deployment) return [`a new deployment of ${at} started${WAITS.has(now.status) ? '' : `; it ${says(now.status)}`}`];
  if (now.status === was.status || WAITS.has(now.status)) return [];
  return [`the deployment of ${at} ${says(now.status)}`];
}

/**
 * A check of a monitor on the deployments to an environment, at `nowMs`, with the mark it kept: as `pullRequestMonitorOutcome`.
 * The first check only takes its mark: a deployment that ended before the wait cannot be told from one that ended after it.
 */
export function deploymentMonitorOutcome(d: MonitoredDeployment, mark: MonitorMark | undefined, nowMs: number): MonitorOutcome {
  const now = observeDeployment(d);
  if (!now) return { met: true, note: `${d.url} names no repository now. Name the right one if you still wait on it` };
  const fingerprint = deploymentFingerprintOf(now);
  const next: MonitorMark = { fingerprint, observed: now, observedAt: new Date(nowMs).toISOString() };
  if (mark?.fingerprint === fingerprint) return { met: false, result: `${d.url} did not change (fingerprint ${fingerprint})` };
  const changes = deploymentChanges(isDeploymentObserved(mark?.observed) ? mark.observed : undefined, now);
  if (changes.length > 0) return { met: true, note: `${d.url} changed: ${changes.join('; ')}`, mark: next };
  return { met: false, result: mark ? `${d.url} changed, but in no way that wakes the job (fingerprint ${fingerprint})` : `${d.url} observed (fingerprint ${fingerprint})`, mark: next };
}
