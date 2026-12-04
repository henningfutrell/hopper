// Monitor wakes of a conductor (issue #3177 part 5, design.md "Conductors: monitor wakes"). A conductor names the outside
// objects it watches (`wakeOnMonitors`), each written as a wait's `on:` line with its repository: `pr owner/name#N`,
// `issue owner/name#N`, `branch owner/name@<branch>` or `deployment owner/name@<environment>`. At most every
// `monitorEveryMinutes` the conductor service reads each one, as a wake-on-change monitor does (issue #3175, monitors.ts):
// it compares the object's fingerprint with the mark the conductor keeps for it, and only a **meaningful** change is a change
// for the conductor. The same state never wakes it twice, and the first read only observes. The read is the user's own
// connection's; the change carries the monitor's note, which the hopper made, never an object's text. Pure.
import { deploymentMonitorOutcome, type MonitoredDeployment } from './deployment-monitors.ts';
import { branchMonitorOutcome, issueMonitorOutcome, pullRequestMonitorOutcome, type MonitoredBranch, type MonitoredIssue, type MonitoredPullRequest, type MonitorMark, type MonitorReads } from './monitors.ts';

/** The most objects a conductor watches, and the bounds of how often it reads them, in minutes. */
export const MAX_WAKE_ON_MONITORS = 20;
export const MONITOR_EVERY_MINUTES = { min: 1, max: 1_440 } as const;
/** How often it reads them when its setting does not say. */
export const DEFAULT_MONITOR_EVERY_MINUTES = 5;
/** The most changes a conductor keeps for its next turn: older ones are dropped first. */
export const MAX_PENDING_MONITOR_CHANGES = 40;

/** One object a conductor watches. */
export type ConductorMonitor =
  | { kind: 'pull_request' | 'issue'; repo: string; number: number }
  | { kind: 'branch'; repo: string; branch: string }
  | { kind: 'deployment'; repo: string; environment: string };

/** A monitor's change as a conductor's change: the watched object, as it is written, and the monitor's note. */
export interface MonitorSeen { watch: string; note: string }

const REPO = String.raw`([\w.-]+\/[\w.-]+)`;
const NUMBERED = new RegExp(String.raw`^(pr|issue)\s+${REPO}#(\d+)$`, 'i');
const AT = new RegExp(String.raw`^(branch|deployment)\s+${REPO}@([\w./-]+)$`, 'i');

/** The object `text` names, or undefined. */
export function parseMonitor(text: string): ConductorMonitor | undefined {
  const s = text.trim().replace(/\s+/g, ' ');
  const n = NUMBERED.exec(s);
  if (n) return { kind: n[1]!.toLowerCase() === 'pr' ? 'pull_request' : 'issue', repo: n[2]!, number: Number(n[3]) };
  const a = AT.exec(s);
  if (!a) return undefined;
  return a[1]!.toLowerCase() === 'branch' ? { kind: 'branch', repo: a[2]!, branch: a[3]! } : { kind: 'deployment', repo: a[2]!, environment: a[3]! };
}

/** The key of a watched object: its kind and its repository in lower case, so `Octo/App` and `octo/app` are one. */
export function monitorKey(m: ConductorMonitor): string {
  const repo = m.repo.toLowerCase();
  switch (m.kind) {
    case 'pull_request': return `pr ${repo}#${m.number}`;
    case 'issue': return `issue ${repo}#${m.number}`;
    case 'branch': return `branch ${repo}@${m.branch}`;
    case 'deployment': return `deployment ${repo}@${m.environment}`;
  }
}

/** Why `watch` is no list of watched objects, or undefined. `everyMinutes`: how often it reads them (absent: the default). */
export function monitorWakeProblem(watch: readonly string[], everyMinutes?: number): string | undefined {
  if (everyMinutes !== undefined && !(Number.isInteger(everyMinutes) && everyMinutes >= MONITOR_EVERY_MINUTES.min && everyMinutes <= MONITOR_EVERY_MINUTES.max)) {
    return `a conductor reads what it watches every ${MONITOR_EVERY_MINUTES.min} to ${MONITOR_EVERY_MINUTES.max} minutes`;
  }
  if (watch.length > MAX_WAKE_ON_MONITORS) return `a conductor watches at most ${MAX_WAKE_ON_MONITORS} pull requests, issues, branches and deployments`;
  const keys: string[] = [];
  for (const w of watch) {
    const m = parseMonitor(w);
    if (!m) return `${w} is nothing a conductor watches (pr owner/name#N, issue owner/name#N, branch owner/name@<branch> or deployment owner/name@<environment>)`;
    const key = monitorKey(m);
    if (keys.includes(key)) return `${w} is named twice`;
    keys.push(key);
  }
  return undefined;
}

/** Whether the objects are due to be read at `now`: never read, or read `everyMinutes` or more ago. */
export const monitorsDue = (readAt: string | undefined, everyMinutes: number | undefined, now: Date, minuteMs = 60_000): boolean =>
  !readAt || now.getTime() - Date.parse(readAt) >= (everyMinutes ?? DEFAULT_MONITOR_EVERY_MINUTES) * minuteMs;

/** A read of one object, as the user's connection answers it; a throw: it cannot read it now. */
export async function readMonitor(reads: MonitorReads, m: ConductorMonitor): Promise<MonitoredPullRequest | MonitoredIssue | MonitoredBranch | MonitoredDeployment> {
  const none = (what: string): never => { throw new Error(`the hopper reads no ${what} for a conductor: connect GitHub`); };
  switch (m.kind) {
    case 'pull_request': return reads.monitoredPullRequest ? reads.monitoredPullRequest(m.repo, m.number) : none('pull request');
    case 'issue': return reads.monitoredIssue ? reads.monitoredIssue(m.repo, m.number) : none('issue');
    case 'branch': return reads.monitoredBranch ? reads.monitoredBranch(m.repo, m.branch) : none('branch');
    case 'deployment': return reads.monitoredDeployment ? reads.monitoredDeployment(m.repo, m.environment) : none('deployment');
  }
}

/**
 * What one read of `m` means for the conductor, with the mark it keeps for it: a change (the monitor's note) and the new
 * mark; or no change, with the mark to keep (absent: keep the one it has) and, when the object cannot be read whole or is
 * not there, why. The first read (no mark) only observes: a conductor wakes on what changed after it began to watch. An
 * object it saw that is gone now is a change once: its mark's fingerprint becomes `gone`.
 */
export function monitorRead(m: ConductorMonitor, read: MonitoredPullRequest | MonitoredIssue | MonitoredBranch | MonitoredDeployment, mark: MonitorMark | undefined, now: Date): { change?: MonitorSeen; mark?: MonitorMark; problem?: string } {
  const nowMs = now.getTime();
  const out = m.kind === 'pull_request' ? pullRequestMonitorOutcome(read as MonitoredPullRequest, mark, nowMs, nowMs)
    : m.kind === 'issue' ? issueMonitorOutcome(read as MonitoredIssue, mark, nowMs, nowMs)
      : m.kind === 'branch' ? branchMonitorOutcome(read as MonitoredBranch, mark, nowMs)
        : deploymentMonitorOutcome(read as MonitoredDeployment, mark, nowMs);
  if (!out.met) return { ...(out.mark ? { mark: out.mark } : {}), ...(out.broken ? { problem: out.result } : {}) };
  // A met outcome with no mark: the object is not there. The words for a waiting job go.
  const note = out.note.replace(/\. Name the right one if you still wait on it$/, '');
  if (!out.mark) {
    if (!mark || mark.fingerprint === GONE) return { problem: note };
    return { change: { watch: monitorKey(m), note }, mark: { ...mark, fingerprint: GONE, observedAt: now.toISOString() } };
  }
  return mark ? { change: { watch: monitorKey(m), note }, mark: out.mark } : { mark: out.mark };
}

/** The fingerprint of a mark whose object is gone. */
const GONE = 'gone';
