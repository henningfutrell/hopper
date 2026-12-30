// The items jobs' waits name (issue #1508, `JobSource.endedWatched`, domain/watched-items.ts): each read by its number. A
// number is a pull request or an issue: the pull request read first, then the issue. A run is read through Actions. One
// GitHub does not know — no such repository, item or run (issue #1691) — is `not_found`: it never ends, so the job is told.
// One whose read throws otherwise is logged and left out: asked again at the next sync. The pull request a wait on its checks
// (issue #1694 part 2) or its review (part 3) names is read by its number; so is the one a wake-on-change monitor reads (issue #3175),
// and the issue one reads (part 2); a branch one reads, its tip and the checks of that commit (part 3); the deployments to an
// environment one reads, the newest one and its newest status (part 4). An open issue that carries `hopper:done` ended too
// (issue #3330): its job's pull request merged on the landing branch, which closes no issue while the default branch is another.
// A closed issue says whether a merged pull request closed it (`merged`, issue #3555): a dependency is met only by a merged change.
import type { MonitoredDeployment } from '../../domain/deployment-monitors.ts';
import type { MonitoredIssue, MonitoredBranch, MonitoredPullRequest } from '../../domain/monitors.ts';
import type { WaitedChecks, WaitedReviews } from '../../domain/wait-checks.ts';
import { NOT_FOUND, type WatchedEnd, type WatchedRef } from '../../domain/watched-items.ts';
import { GitHubApiError, type GitHubApi } from './api.ts';
import { LABEL_DONE } from './labels.ts';

/** GitHub said the thing does not exist: 404 or 410, or GraphQL's "Could not resolve to …". Not a refusal (403), not a rate limit. */
const notFound = (e: unknown): boolean =>
  e instanceof GitHubApiError && e.permanent && (e.status === 404 || e.status === 410 || /could not resolve to|\bnot found\b/i.test(e.message));

const urlOf = (ref: WatchedRef): string =>
  ref.kind === 'run' ? `https://github.com/${ref.repo}/actions/runs/${ref.runId}` : `https://github.com/${ref.repo}/issues/${ref.number}`;

async function endOf(api: Pick<GitHubApi, 'pullRequest' | 'getIssue' | 'workflowRun' | 'closingPullRequest'>, ref: WatchedRef): Promise<WatchedEnd | undefined> {
  if (ref.kind === 'run') {
    if (!api.workflowRun) return undefined;
    const run = await api.workflowRun(ref.repo, ref.runId);
    return run.status === 'completed' ? { ref, url: run.url, state: run.conclusion ?? 'completed' } : undefined;
  }
  const pr = await api.pullRequest(ref.repo, ref.number);
  if (pr) {
    const at = pr.mergedAt ?? pr.closedAt;
    return pr.state === 'open' ? undefined : { ref, url: pr.url, state: pr.state, ...(at ? { at } : {}) };
  }
  const issue = await api.getIssue(ref.repo, ref.number);
  if (issue.state === 'closed') {
    const merged = issue.stateReason !== 'not_planned' && issue.stateReason !== 'duplicate' && (await api.closingPullRequest(ref.repo, ref.number)) !== undefined;
    return { ref, url: issue.url, state: 'closed', ...(issue.closedAt ? { at: issue.closedAt } : {}), ...(merged ? { merged: true as const } : {}) };
  }
  return issue.labels.some((l) => l.toLowerCase() === LABEL_DONE) ? { ref, url: issue.url, state: 'done' } : undefined;
}

export async function endedWatched(api: Pick<GitHubApi, 'pullRequest' | 'getIssue' | 'workflowRun' | 'closingPullRequest'>, refs: WatchedRef[]): Promise<WatchedEnd[]> {
  const ended: WatchedEnd[] = [];
  for (const ref of refs) {
    try {
      const e = await endOf(api, ref);
      if (e) ended.push(e);
    } catch (e) {
      if (notFound(e)) {
        ended.push({ ref, url: urlOf(ref), state: NOT_FOUND });
        continue;
      }
      const what = ref.kind === 'run' ? `run ${ref.runId} of ${ref.repo}` : `${ref.repo}#${ref.number}`;
      console.warn(`hopper: the waited ${what} was not read, asked again at the next sync: ${(e as Error).message}`);
    }
  }
  return ended;
}

/** A pull request a wait on its checks names (issue #1694): its state, its checks and its last push; `not_found` when the number names none. */
export async function waitedChecks(api: Pick<GitHubApi, 'pullRequest'>, repo: string, number: number): Promise<WaitedChecks> {
  const url = `https://github.com/${repo}/pull/${number}`;
  const pr = await api.pullRequest(repo, number).catch((e: unknown) => { if (notFound(e)) return undefined; throw e; });
  if (!pr) return { url, state: 'not_found' };
  return { url: pr.url, state: pr.state, ...(pr.checks ? { checks: pr.checks } : {}), ...(pr.headCommittedAt ? { headCommittedAt: pr.headCommittedAt } : {}) };
}

/** A pull request a wait on its review names (issue #1694 part 3): its state and its reviews; `not_found` when the number names none. */
export async function waitedReviews(api: Pick<GitHubApi, 'pullRequest' | 'pullRequestReviews'>, repo: string, number: number): Promise<WaitedReviews> {
  const url = `https://github.com/${repo}/pull/${number}`;
  const pr = await api.pullRequest(repo, number).catch((e: unknown) => { if (notFound(e)) return undefined; throw e; });
  if (!pr) return { url, state: 'not_found' };
  if (pr.state !== 'open' || !api.pullRequestReviews) return { url: pr.url, state: pr.state };
  return { url: pr.url, state: pr.state, reviews: await api.pullRequestReviews(repo, number) };
}

/**
 * A pull request a wake-on-change monitor reads (issue #3175): its state, draft, merge conflicts, checks, last push, and while
 * it is open its reviews (absent when GitHub's reviews are not read); `not_found` when the number names none.
 */
export async function monitoredPullRequest(api: Pick<GitHubApi, 'pullRequest' | 'pullRequestReviews'>, repo: string, number: number): Promise<MonitoredPullRequest> {
  const url = `https://github.com/${repo}/pull/${number}`;
  const pr = await api.pullRequest(repo, number).catch((e: unknown) => { if (notFound(e)) return undefined; throw e; });
  if (!pr) return { url, state: 'not_found' };
  const reviews = pr.state === 'open' && api.pullRequestReviews ? await api.pullRequestReviews(repo, number) : undefined;
  return {
    url: pr.url, state: pr.state, draft: pr.isDraft, conflicting: pr.conflicting, ...(pr.checks ? { checks: pr.checks } : {}),
    ...(pr.headCommittedAt ? { headCommittedAt: pr.headCommittedAt } : {}), ...(reviews ? { reviews } : {}),
  };
}

/**
 * An issue a wake-on-change monitor reads (issue #3175 part 2): its state, why it was closed, title, body, labels and assignees,
 * and while it is open its comments, by id and time only; `not_found` when GitHub knows no such issue.
 */
export async function monitoredIssue(api: Pick<GitHubApi, 'getIssue' | 'listComments'>, repo: string, number: number): Promise<MonitoredIssue> {
  const issue = await api.getIssue(repo, number).catch((e: unknown) => { if (notFound(e)) return undefined; throw e; });
  if (!issue) return { url: `https://github.com/${repo}/issues/${number}`, state: 'not_found' };
  const comments = issue.state === 'open' ? (await api.listComments(repo, number)).map((c) => ({ id: c.id, createdAt: c.createdAt })) : undefined;
  return {
    url: issue.url, state: issue.state, ...(issue.stateReason ? { stateReason: issue.stateReason } : {}), title: issue.title, body: issue.body,
    labels: issue.labels, assignees: issue.assignees, ...(comments ? { comments } : {}),
  };
}

/**
 * A branch a wake-on-change monitor reads (issue #3175 part 3): the branch's tip, then the name and state of each
 * check of that commit, never their output; `not_found` when GitHub knows no such branch. A connection that reads no branch
 * or no checks throws, so the check says why.
 */
export async function monitoredBranch(api: Pick<GitHubApi, 'branchFacts' | 'checkRuns'>, repo: string, branch: string): Promise<MonitoredBranch> {
  const url = `https://github.com/${repo}/commits/${branch}`;
  if (!api.branchFacts || !api.checkRuns) throw new GitHubApiError('this GitHub connection reads no branch or checks', true);
  const facts = await api.branchFacts(repo, branch);
  if (!facts) return { url, state: 'not_found' };
  const checks = (await api.checkRuns(repo, facts.tip)).map((c) => ({ name: c.name, state: c.state }));
  return { url, state: 'found', head: facts.tip, checks };
}

/**
 * The deployments to an environment a wake-on-change monitor reads (issue #3175 part 4): the newest one, its commit and the state
 * of its newest status; `not_found` when GitHub knows no such repository. A connection that reads no deployment throws.
 */
export async function monitoredDeployment(api: Pick<GitHubApi, 'latestDeployment'>, repo: string, environment: string): Promise<MonitoredDeployment> {
  const url = `https://github.com/${repo}/deployments/${encodeURIComponent(environment)}`;
  if (!api.latestDeployment) throw new GitHubApiError('this GitHub connection reads no deployment', true);
  let deployment;
  try {
    deployment = await api.latestDeployment(repo, environment);
  } catch (e) {
    if (notFound(e)) return { url, state: 'not_found' };
    throw e;
  }
  return { url, state: 'found', ...(deployment ? { deployment } : {}) };
}
