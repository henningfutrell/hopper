// Wake-on-change monitors (issue #3175, design.md "Wake-on-change monitors"): a job's wait on an outside object the hopper can
// read is tested on a **fingerprint** of that object, not by waking the job to look again. Each check reads the object,
// makes what it observed (`PullRequestObserved`) and its fingerprint (a hash of it, made by the hopper, never by a model), and
// compares it with the **mark** the check kept: the same fingerprint, the job stays parked and no agent turn starts; a
// different one moves the mark, and wakes the job only when the change is **meaningful** (`meaningfulChanges`). So the same
// state never wakes it twice. Part 1: a pull request (`on: pr <N> change`). Not the herdr turn watcher
// (executors/herdr/monitor.ts) and not the component watchers of issue #1077 (ledger drift). Pure.
import { createHash } from 'node:crypto';
import type { ChecksState } from './pull-requests.ts';
import type { WaitedReview } from './wait-checks.ts';

/** What a monitor watches. Part 1: a pull request. */
export type MonitorSource = 'pull_request';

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
  observed: PullRequestObserved;
  observedAt: string;
}

/** The fingerprint of `o`: a hash of its fields in a fixed order. The same state, the same fingerprint. */
export function fingerprintOf(o: PullRequestObserved): string {
  const fields = [o.state, o.draft, o.conflicting, o.checks, o.head ?? '', o.reviews, o.review ?? ''];
  return createHash('sha256').update(JSON.stringify(fields)).digest('hex').slice(0, 16);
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

/**
 * The meaningful changes from `was` to `now`, in a few words each; none: a change the job need not hear of (checks started
 * again after a push, its merge conflicts gone). `newReviewSince`: a review came after the wait began, so the first check
 * counts it even with no mark before it.
 */
export function meaningfulChanges(was: PullRequestObserved | undefined, now: PullRequestObserved, newReviewSince = false): string[] {
  const out: string[] = [];
  if (now.state !== 'open') return [`it was ${now.state}`];
  if (!was) return newReviewSince ? [REVIEW_SAYS[now.review ?? ''] ?? `it got a review (${now.review})`] : [];
  if (now.reviews > was.reviews) out.push(REVIEW_SAYS[now.review ?? ''] ?? `it got a review (${now.review})`);
  if (now.checks !== was.checks && (now.checks === 'passing' || now.checks === 'failing')) out.push(`its checks ${now.checks === 'passing' ? 'passed' : 'failed'}`);
  if (now.head !== was.head) out.push('it got new commits');
  if (now.conflicting && !was.conflicting) out.push('it has merge conflicts');
  if (now.draft !== was.draft) out.push(now.draft ? 'it was made a draft' : 'it was marked ready for review');
  return out;
}

/** What a monitor's check found: met, with the change; else not met, with the mark to keep (absent: keep the one it has). */
export type MonitorOutcome =
  | { met: true; note: string; mark?: MonitorMark }
  | { met: false; result: string; mark?: MonitorMark; broken?: true };

/**
 * A check of a monitor on a pull request, at `nowMs`, for a wait that began at `sinceMs`, with the mark it kept. The same
 * fingerprint: not met, and the job stays parked. A meaningful change: met, once. Another change: the mark moves, not met.
 */
export function pullRequestMonitorOutcome(pr: MonitoredPullRequest, mark: MonitorMark | undefined, sinceMs: number, nowMs: number): MonitorOutcome {
  if (pr.state === 'not_found') return { met: true, note: `${pr.url} is no pull request. Name the right one if you still wait on it` };
  const now = observePullRequest(pr);
  if (!now) return { met: false, result: `the hopper cannot read the ${pr.checks === 'unknown' ? 'checks' : 'reviews'} of ${pr.url}`, broken: true };
  const fingerprint = fingerprintOf(now);
  const next: MonitorMark = { fingerprint, observed: now, observedAt: new Date(nowMs).toISOString() };
  if (mark?.fingerprint === fingerprint) return { met: false, result: `${pr.url} did not change (fingerprint ${fingerprint})` };
  const newReview = (pr.reviews ?? []).some((r) => r.submittedAt !== undefined && Date.parse(r.submittedAt) >= sinceMs);
  const changes = meaningfulChanges(mark?.observed, now, newReview);
  if (changes.length > 0) return { met: true, note: `${pr.url} changed: ${changes.join('; ')}`, mark: next };
  return { met: false, result: mark ? `${pr.url} changed, but in no way that wakes the job (fingerprint ${fingerprint})` : `${pr.url} observed (fingerprint ${fingerprint})`, mark: next };
}
