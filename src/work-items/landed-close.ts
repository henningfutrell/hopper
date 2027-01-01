// The close of a done item's open issue once its merge landed (issue #3589, design.md "The work-item ledger"). A job's
// pull request can merge and leave its issue open: it had no closing keyword and a person merged it, or it merged into
// the landing branch and a batch run made by hand moved it to the tested branch with no closing keyword of its own. The
// ledger holds the item done and its issue open, and nothing closed it. So the ledger's fallback read (fallback-read.ts),
// for each done item GitHub says is still open, checks its merged pull request: a part ("Part of #N") or another issue's
// work stays open; else, when the merge is on the branch where the issue closes — the tested branch of a repository with
// landing batches (its merge commit in it, or its batch run promoted it), any merge in one without —, the hopper comments
// with the pull request's link, once, and closes the issue as completed. The close is recorded on the item's job
// (`work_item.issue_closed`, `via: landing`, with `pullRequest`), so it shows on the job. No new poll: the read's own pass.
import type { NewEvent } from '../domain/types.ts';
import type { LandingBatchRepo } from '../domain/landing-batches.ts';
import { landingOf, pullRequestOf } from '../domain/work-item-landing.ts';
import type { WorkItem } from '../domain/work-items.ts';
import { isPartOf, worksOnAnotherIssue } from '../sources/github/completion.ts';

/** How long after the item got done the read leaves it to the follow's own close (issue #677) and to GitHub's: 10 minutes. */
export const LANDED_CLOSE_GRACE_MS = 10 * 60_000;

/** The GitHub calls of the close, with the user's own GitHub connection. */
export interface LandedCloseGitHub {
  /** A pull request: whether it merged, its body, its head branch and its merge commit. */
  pullRequest(repo: string, number: number): Promise<{ merged: boolean; body: string; headRef?: string; mergeSha?: string }>;
  /** Whether commit `sha` is on `branch`: GitHub's compare of the branch with it has no commit ahead. */
  onBranch(repo: string, branch: string, sha: string): Promise<boolean>;
  closeAsCompleted(repo: string, number: number): Promise<void>;
  /** The bodies of the issue's comments. */
  comments(repo: string, number: number): Promise<string[]>;
  comment(repo: string, number: number, body: string): Promise<void>;
}

/** What the hopper says on the issue it closes: neutral, the pull request's link only. */
export const landedCloseComment = (url: string): string =>
  `Closed after the merge of ${url}. The merge did not close this issue.`;

const issueOf = (url: string): { repo: string; number: number } | undefined => {
  const m = /\/([^/]+\/[^/]+)\/issues\/(\d+)$/.exec(url);
  return m ? { repo: m[1]!, number: Number(m[2]) } : undefined;
};

/** Whether the item is one the close may act on: done by its merged pull request, its issue open, done for the grace. */
export function landedCloseDue(item: Pick<WorkItem, 'key' | 'state' | 'issueState' | 'stateSince' | 'pullRequest' | 'pullRequestState'>, now: string): boolean {
  return item.state === 'done' && item.issueState === 'open' && item.pullRequestState === 'merged' && pullRequestOf(item.pullRequest) !== undefined
    && issueOf(item.key) !== undefined && Date.parse(now) - Date.parse(item.stateSince) >= LANDED_CLOSE_GRACE_MS;
}

/**
 * Close the open issue of done item `item` when its merge landed (see above); the event that records it, or undefined
 * when the issue stays open. `landing`: the repository's landing batches, when it has them.
 */
export async function closeLanded(gh: LandedCloseGitHub, item: Pick<WorkItem, 'key' | 'jobId' | 'pullRequest' | 'landing'>,
  landing: LandingBatchRepo | undefined): Promise<NewEvent | undefined> {
  const issue = issueOf(item.key);
  const ref = pullRequestOf(item.pullRequest);
  if (!issue || !ref || !item.pullRequest) return undefined;
  const pr = await gh.pullRequest(ref.repo, ref.number);
  if (!pr.merged) return undefined;
  const seen = { body: pr.body, repo: ref.repo, ...(pr.headRef ? { headRef: pr.headRef } : {}) };
  if (isPartOf(seen, issue.repo, issue.number) || worksOnAnotherIssue(seen, issue.repo, issue.number)) return undefined;
  if (landing && landingOf(item)?.stage !== 'promoted' && !(pr.mergeSha && await gh.onBranch(ref.repo, landing.tested, pr.mergeSha))) return undefined;
  // The comment first, once: a read after a failed close finds the issue still open and closes it, with no second comment.
  const comment = landedCloseComment(item.pullRequest);
  if (!(await gh.comments(issue.repo, issue.number)).some((c) => c.trim() === comment)) await gh.comment(issue.repo, issue.number, comment);
  await gh.closeAsCompleted(issue.repo, issue.number);
  return {
    type: 'work_item.issue_closed', ...(item.jobId ? { jobId: item.jobId } : {}),
    data: { key: item.key, reason: 'completed', via: 'landing', pullRequest: item.pullRequest },
  };
}
