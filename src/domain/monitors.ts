// Wake-on-change monitors (issue #3175, design.md "Wake-on-change monitors"): a job's wait on an outside object the hopper can
// read is tested on a **fingerprint** of that object, not by waking the job to look again. Each check reads the object,
// makes what it observed (`PullRequestObserved`) and its fingerprint (a hash of it, made by the hopper, never by a model), and
// compares it with the **mark** the check kept: the same fingerprint, the job stays parked and no agent turn starts; a
// different one moves the mark, and wakes the job only when the change is **meaningful** (`meaningfulChanges`). So the same
// state never wakes it twice. Part 1: a pull request (`on: pr <N> change`). Part 2: an issue, a ticket (`on: issue <N> change`):
// its state, labels, assignees, comments and a hash of its title and body, never their text. Part 3: a branch's checks, the checks of
// a branch's tip (`on: branch <name>`): its tip commit and the state of each check. Part 4: the deployments to an environment
// (`on: deployment <environment>`, deployment-monitors.ts). Part 5: the Signals about one entity link (`on: signal <kind>:<ref>`,
// signal-monitors.ts), read from the hopper's own database. Part 8: the changes that wake a job, a setting (monitor-changes.ts,
// `wakeOn`). Not the herdr turn watcher
// (executors/herdr/monitor.ts) and not the component watchers of issue #1077 (ledger drift). Pure.
import { createHash } from 'node:crypto';
import type { ChecksState } from './pull-requests.ts';
import type { WaitedReview } from './wait-checks.ts';
import type { DeploymentObserved, MonitoredDeployment } from './deployment-monitors.ts';
import type { SignalObserved } from './signal-monitors.ts';
import type { PluginObserved } from './plugin-monitors.ts';
import { change, changeOutcome, ENDED, type MonitorChange } from './monitor-changes.ts';

/** What a monitor watches. Part 1: a pull request; part 2: an issue; part 3: a branch's checks; part 4: the deployments to an environment; part 5: the Signals about one entity link. */
export type MonitorSource = 'pull_request' | 'issue' | 'branch' | 'deployment' | 'signal';

/** A pull request a monitor reads, as the job's source reads it; `not_found`: the number names none. `checks` absent: it has none. */
export interface MonitoredPullRequest {
  url: string;
  state: 'open' | 'closed' | 'merged' | 'not_found';
  draft?: boolean;
  conflicting?: boolean;
  checks?: ChecksState;
  /** When its head commit was committed: a push makes a new one. */
  headCommittedAt?: string;
  /** Its reviews; absent: the source cannot read them. */
  reviews?: WaitedReview[];
}

/** What a check observed of a pull request: the fields its fingerprint is made of. */
export interface PullRequestObserved {
  state: 'open' | 'closed' | 'merged';
  draft: boolean;
  conflicting: boolean;
  checks: Exclude<ChecksState, 'unknown'> | 'none';
  head?: string;
  reviews: number;
  /** The newest review's state. */
  review?: string;
}

/** What a monitor's check keeps: the fingerprint of the state it last observed, that state, and when. */
export interface MonitorMark {
  fingerprint: string;
  observed: Observed;
  observedAt: string;
}

type Observed = PullRequestObserved | IssueObserved | BranchObserved | DeploymentObserved | SignalObserved | PluginObserved;
const isPullRequestObserved = (o: Observed | undefined): o is PullRequestObserved => o !== undefined && 'draft' in o;
const isIssueObserved = (o: Observed | undefined): o is IssueObserved => o !== undefined && 'text' in o;
const isBranchObserved = (o: Observed | undefined): o is BranchObserved => o !== undefined && 'failing' in o;
/** A hash of `fields` in their order: what every monitor's fingerprint is. */
export const hash = (fields: unknown[]): string => createHash('sha256').update(JSON.stringify(fields)).digest('hex').slice(0, 16);

/** The fingerprint of `o`: a hash of its fields in a fixed order. The same state, the same fingerprint. */
export function fingerprintOf(o: PullRequestObserved): string {
  return hash([o.state, o.draft, o.conflicting, o.checks, o.head ?? '', o.reviews, o.review ?? '']);
}

const byTime = (x: WaitedReview, y: WaitedReview): number => Date.parse(x.submittedAt ?? '') - Date.parse(y.submittedAt ?? '');

/** What `pr` shows, as a monitor observes it; undefined when it cannot be observed whole (its checks or reviews not readable). */
export function observePullRequest(pr: MonitoredPullRequest): PullRequestObserved | undefined {
  if (pr.state === 'not_found' || pr.checks === 'unknown') return undefined;
  if (pr.state === 'open' && !pr.reviews) return undefined;
  const reviews = pr.reviews ?? [];
  const newest = [...reviews].sort(byTime).at(-1);
  return {
    state: pr.state, draft: pr.draft ?? false, conflicting: pr.conflicting ?? false, checks: pr.checks ?? 'none', reviews: reviews.length,
    ...(pr.headCommittedAt ? { head: pr.headCommittedAt } : {}), ...(newest ? { review: newest.state } : {}),
  };
}

const REVIEW_SAYS: Record<string, string> = { approved: 'it was approved', changes_requested: 'it got a review that asks for changes', commented: 'it got a review with comments', dismissed: 'it had a review dismissed' };
const review = (state: string | undefined): MonitorChange => change(REVIEW_SAYS[state ?? ''] ?? `it got a review (${state})`, 'review');

/**
 * The meaningful changes from `was` to `now`, in a few words each; none: a change the job need not hear of (checks started
 * again after a push, its merge conflicts gone). `newReviewSince`: a review came after the wait began, so the first check
 * counts it even with no mark before it.
 */
export function meaningfulChanges(was: PullRequestObserved | undefined, now: PullRequestObserved, newReviewSince = false): MonitorChange[] {
  const out: MonitorChange[] = [];
  if (now.state !== 'open') return [change(`it was ${now.state}`, ENDED)];
  if (!was) return newReviewSince ? [review(now.review)] : [];
  if (now.reviews > was.reviews) out.push(review(now.review));
  if (now.checks !== was.checks && now.checks === 'passing') out.push(change('its checks passed', 'checks_passed'));
  if (now.checks !== was.checks && now.checks === 'failing') out.push(change('its checks failed', 'checks_failed'));
  if (now.head !== was.head) out.push(change('it got new commits', 'commits'));
  if (now.conflicting && !was.conflicting) out.push(change('it has merge conflicts', 'conflicts'));
  if (now.draft !== was.draft) out.push(now.draft ? change('it was made a draft', 'draft') : change('it was marked ready for review', 'ready'));
  return out;
}

/** What a job's source reads for its monitors (issue #3175), each by its number or branch. A throw: it cannot read it now. Absent: not read. */
export interface MonitorReads {
  monitoredPullRequest?(repo: string, number: number): Promise<MonitoredPullRequest>;
  /** Part 2. */
  monitoredIssue?(repo: string, number: number): Promise<MonitoredIssue>;
  /** Part 3: a branch's checks: its tip and the checks of that commit. */
  monitoredBranch?(repo: string, branch: string): Promise<MonitoredBranch>;
  /** Part 4: the deployments to an environment: the newest one and the state of its newest status. */
  monitoredDeployment?(repo: string, environment: string): Promise<MonitoredDeployment>;
}

/**
 * What a monitor's check found: met, with the change and (part 9) the keys of the changes that woke the job; else not met, with
 * the mark to keep (absent: keep the one it has).
 */
export type MonitorOutcome =
  | { met: true; note: string; mark?: MonitorMark; keys?: string[] }
  | { met: false; result: string; mark?: MonitorMark; broken?: true };

/**
 * A check of a monitor on a pull request, at `nowMs`, for a wait that began at `sinceMs`, with the mark it kept. The same
 * fingerprint: not met, and the job stays parked. A meaningful change `wakeOn` names (absent: any): met, once. Another change:
 * the mark moves, not met.
 */
export function pullRequestMonitorOutcome(pr: MonitoredPullRequest, mark: MonitorMark | undefined, sinceMs: number, nowMs: number, wakeOn?: readonly string[]): MonitorOutcome {
  if (pr.state === 'not_found') return { met: true, note: `${pr.url} is no pull request. Name the right one if you still wait on it` };
  const now = observePullRequest(pr);
  if (!now) return { met: false, result: `the hopper cannot read the ${pr.checks === 'unknown' ? 'checks' : 'reviews'} of ${pr.url}`, broken: true };
  const fingerprint = fingerprintOf(now);
  const next: MonitorMark = { fingerprint, observed: now, observedAt: new Date(nowMs).toISOString() };
  if (mark?.fingerprint === fingerprint) return { met: false, result: `${pr.url} did not change (fingerprint ${fingerprint})` };
  const newReview = (pr.reviews ?? []).some((r) => r.submittedAt !== undefined && Date.parse(r.submittedAt) >= sinceMs);
  const was = isPullRequestObserved(mark?.observed) ? mark.observed : undefined;
  return changeOutcome(pr.url, meaningfulChanges(was, now, newReview), wakeOn, mark !== undefined, next);
}

/** An issue a monitor reads, as the job's source reads it; `not_found`: the number names none. `comments` absent: not read. */
export interface MonitoredIssue {
  url: string;
  state: 'open' | 'closed' | 'not_found';
  /** Why it was closed (`completed`, `not_planned`, `duplicate`). */
  stateReason?: string;
  title?: string;
  body?: string;
  labels?: string[];
  assignees?: string[];
  /** Its comments, by their ids (increasing) and when each was made; absent: the source cannot read them. */
  comments?: { id: number; createdAt: string }[];
}

/** What a check observed of an issue. `text`: a hash of its title and body, so the mark keeps none of its text. */
export interface IssueObserved {
  state: 'open' | 'closed';
  reason?: string;
  labels: string[];
  assignees: string[];
  comments: number;
  /** The id of its newest comment. */
  lastComment?: number;
  text: string;
}

const sorted = (xs: string[] | undefined): string[] => [...(xs ?? [])].sort();

/** What `issue` shows, as a monitor observes it; undefined while it is open and its comments cannot be read. */
export function observeIssue(issue: MonitoredIssue): IssueObserved | undefined {
  if (issue.state === 'not_found' || (issue.state === 'open' && !issue.comments)) return undefined;
  const comments = issue.comments ?? [];
  const last = comments.reduce<number | undefined>((m, c) => (m === undefined || c.id > m ? c.id : m), undefined);
  return {
    state: issue.state, ...(issue.stateReason ? { reason: issue.stateReason } : {}), labels: sorted(issue.labels), assignees: sorted(issue.assignees),
    comments: comments.length, ...(last !== undefined ? { lastComment: last } : {}), text: hash([issue.title ?? '', issue.body ?? '']),
  };
}

/** The fingerprint of an issue's `o`: a hash of its fields in a fixed order. */
export function issueFingerprintOf(o: IssueObserved): string {
  return hash([o.state, o.reason ?? '', o.labels, o.assignees, o.comments, o.lastComment ?? 0, o.text]);
}

const newComments = (n: number): MonitorChange => change(`it got ${n} new comment${n === 1 ? '' : 's'}`, 'comment');

/**
 * The meaningful changes of an issue from `was` to `now`; none: a change the job need not hear of (a comment deleted, an
 * assignee removed). `newSince`: comments made after the wait began, counted at the first check with no mark before it.
 */
export function issueChanges(was: IssueObserved | undefined, now: IssueObserved, newSince = 0): MonitorChange[] {
  if (now.state === 'closed') return [change(`it was closed${now.reason ? ` (${now.reason})` : ''}`, ENDED)];
  if (!was) return newSince > 0 ? [newComments(newSince)] : [];
  const out: MonitorChange[] = [];
  if (now.lastComment !== undefined && now.lastComment !== was.lastComment && now.comments >= was.comments) out.push(newComments(Math.max(1, now.comments - was.comments)));
  const added = now.labels.filter((l) => !was.labels.includes(l)).map((l) => `+${l}`);
  const removed = was.labels.filter((l) => !now.labels.includes(l)).map((l) => `-${l}`);
  if (added.length + removed.length > 0) out.push(change(`its labels changed: ${[...added, ...removed].join(' ')}`, 'labels'));
  if (now.assignees.some((a) => !was.assignees.includes(a))) out.push(change('it was assigned', 'assigned'));
  if (now.text !== was.text) out.push(change('its title or body was edited', 'edited'));
  return out;
}

/** A check of a monitor on an issue: as `pullRequestMonitorOutcome`, of an issue. */
export function issueMonitorOutcome(issue: MonitoredIssue, mark: MonitorMark | undefined, sinceMs: number, nowMs: number, wakeOn?: readonly string[]): MonitorOutcome {
  if (issue.state === 'not_found') return { met: true, note: `${issue.url} is no issue. Name the right one if you still wait on it` };
  const now = observeIssue(issue);
  if (!now) return { met: false, result: `the hopper cannot read the comments of ${issue.url}`, broken: true };
  const fingerprint = issueFingerprintOf(now);
  const next: MonitorMark = { fingerprint, observed: now, observedAt: new Date(nowMs).toISOString() };
  if (mark?.fingerprint === fingerprint) return { met: false, result: `${issue.url} did not change (fingerprint ${fingerprint})` };
  const since = (issue.comments ?? []).filter((c) => Date.parse(c.createdAt) >= sinceMs).length;
  return changeOutcome(issue.url, issueChanges(isIssueObserved(mark?.observed) ? mark.observed : undefined, now, since), wakeOn, mark !== undefined, next);
}

/**
 * A branch a monitor reads (part 3): the checks of its tip, as the job's source reads them; `not_found`: the branch
 * is gone. `head` absent: its tip not read; `checks` absent: its checks not read.
 */
export interface MonitoredBranch {
  url: string;
  state: 'found' | 'not_found';
  head?: string;
  /** Each check of the tip commit, by its name (a check run) or its context (a commit status), and its state. */
  checks?: { name: string; state: ChecksState }[];
}

/** What a check observed of a branch's checks: its tip, the combined state of its checks, and the names of those that failed. */
export interface BranchObserved {
  head: string;
  checks: Exclude<ChecksState, 'unknown'> | 'none';
  failing: string[];
}

/** What `p` shows, as a monitor observes it; undefined when its tip or its checks are not read. A check the hopper cannot tell runs. */
export function observeBranch(p: MonitoredBranch): BranchObserved | undefined {
  if (p.state === 'not_found' || !p.head || !p.checks) return undefined;
  const states = p.checks.map((c) => (c.state === 'unknown' ? 'pending' : c.state));
  const checks = states.length === 0 ? 'none' : states.includes('failing') ? 'failing' : states.includes('pending') ? 'pending' : 'passing';
  return { head: p.head, checks, failing: sorted(p.checks.filter((c) => c.state === 'failing').map((c) => c.name)) };
}

/** The fingerprint of a branch's `o`: a hash of its fields in a fixed order. */
export function branchFingerprintOf(o: BranchObserved): string {
  return hash([o.head, o.checks, o.failing]);
}

/**
 * The meaningful changes of a branch's checks from `was` to `now`: the checks of its tip ended (passed or failed) where they had not,
 * at a new tip, or more of them failed. None: a new tip whose checks run or have not started, or checks run again.
 */
export function branchChanges(was: BranchObserved | undefined, now: BranchObserved): MonitorChange[] {
  if (!was || (now.checks !== 'passing' && now.checks !== 'failing')) return [];
  const newTip = now.head !== was.head;
  const ended = newTip || now.checks !== was.checks || now.failing.some((f) => !was.failing.includes(f));
  if (!ended) return [];
  const at = now.head.slice(0, 7);
  return [now.checks === 'passing' ? change(`its checks passed at ${at}`, 'checks_passed') : change(`its checks failed at ${at}: ${now.failing.join(', ')}`, 'checks_failed')];
}

/**
 * A check of a monitor on a branch's checks, at `nowMs`, with the mark it kept: as `pullRequestMonitorOutcome`. The first check only
 * takes its mark: checks that ended before the wait cannot be told from those that ended after it, so they wake no job.
 */
export function branchMonitorOutcome(p: MonitoredBranch, mark: MonitorMark | undefined, nowMs: number, wakeOn?: readonly string[]): MonitorOutcome {
  if (p.state === 'not_found') return { met: true, note: `${p.url} names no branch now. Name the right one if you still wait on it` };
  const now = observeBranch(p);
  if (!now) return { met: false, result: `the hopper cannot read the ${p.head ? 'checks' : 'tip'} of ${p.url}`, broken: true };
  const fingerprint = branchFingerprintOf(now);
  const next: MonitorMark = { fingerprint, observed: now, observedAt: new Date(nowMs).toISOString() };
  if (mark?.fingerprint === fingerprint) return { met: false, result: `${p.url} did not change (fingerprint ${fingerprint})` };
  return changeOutcome(p.url, branchChanges(isBranchObserved(mark?.observed) ? mark.observed : undefined, now), wakeOn, mark !== undefined, next);
}
