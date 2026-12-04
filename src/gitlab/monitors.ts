// Wake-on-change monitors on GitLab (issue #3175 part 10, design.md "Wake-on-change monitors"): what the GitLab source reads for
// a GitLab job's monitor, with the GitLab account's token (a system secret of the vault). It gives the same shapes GitHub's reads
// give (domain/monitors.ts, domain/deployment-monitors.ts), so the same fingerprints and changes test them: a merge request
// (`on: pr <N> change`), an issue (`on: issue <N> change`), a branch's pipeline, the statuses of its tip (`on: branch <name>`),
// and the deployments to an environment (`on: deployment <environment>`). Text is never kept: a note is read by id and time,
// and GitLab's own approval lines only by their first words.
import type { WaitedReview } from '../domain/wait-checks.ts';
import type { MonitoredBranch, MonitoredIssue, MonitoredPullRequest } from '../domain/monitors.ts';
import type { MonitoredDeployment } from '../domain/deployment-monitors.ts';
import { GitLabNotFound, type GitLabApi, type GitLabNoteAt } from './api.ts';
import { checksOf } from './follow.ts';
import { jobState } from './done-criteria.ts';

type Api = Pick<GitLabApi, 'mergeRequest' | 'commitTime' | 'notes' | 'issue' | 'branchTip' | 'commitStatuses' | 'latestDeployment'>;

/** `read()`, or undefined when GitLab answers 404 or 410. */
async function found<T>(read: () => Promise<T>): Promise<T | undefined> {
  try { return await read(); } catch (e) { if (e instanceof GitLabNotFound) return undefined; throw e; }
}

/** GitLab's own lines that are reviews of a merge request, by their first words. */
const REVIEW_LINES: [RegExp, string][] = [[/^approved this merge request/i, 'approved'], [/^unapproved this merge request/i, 'dismissed'], [/^requested changes/i, 'changes_requested']];

/** A merge request's reviews: each note by a person (`commented`), and each approval, unapproval or request for changes. */
export function reviewsOf(notes: GitLabNoteAt[]): WaitedReview[] {
  return notes.flatMap((n) => {
    const state = n.system ? REVIEW_LINES.find(([re]) => re.test(n.body))?.[1] : 'commented';
    return state ? [{ state, ...(n.createdAt ? { submittedAt: n.createdAt } : {}) }] : [];
  });
}

/** A merge request a monitor reads: its state, draft, merge conflicts, head pipeline, last commit and, while open, its reviews. */
export async function monitoredMergeRequest(api: Api, baseUrl: string, project: string, iid: number): Promise<MonitoredPullRequest> {
  const m = await found(() => api.mergeRequest(project, iid));
  if (!m) return { url: `${baseUrl}/${project}/-/merge_requests/${iid}`, state: 'not_found' };
  const open = m.state === 'opened' || m.state === 'locked';
  const checks = checksOf(m.pipeline);
  const committed = m.sha ? await api.commitTime(project, m.sha) : undefined;
  const reviews = open ? reviewsOf(await api.notes(project, 'merge_requests', iid)) : undefined;
  return {
    url: m.url, state: open ? 'open' : m.state === 'merged' ? 'merged' : 'closed', draft: m.draft, conflicting: m.conflicting,
    ...(checks !== 'none' ? { checks } : {}), ...(committed ? { headCommittedAt: committed } : {}), ...(reviews ? { reviews } : {}),
  };
}

/** An issue a monitor reads: its state, title, description, labels, assignees and, while open, its comments by id and time. */
export async function monitoredGitLabIssue(api: Api, baseUrl: string, project: string, iid: number): Promise<MonitoredIssue> {
  const i = await found(() => api.issue(project, iid));
  if (!i) return { url: `${baseUrl}/${project}/-/issues/${iid}`, state: 'not_found' };
  const comments = i.state === 'opened'
    ? (await api.notes(project, 'issues', iid)).filter((n) => !n.system).map((n) => ({ id: n.id, createdAt: n.createdAt }))
    : undefined;
  return {
    url: i.url, state: i.state === 'closed' ? 'closed' : 'open', title: i.title, body: i.description, labels: i.labels, assignees: i.assignees,
    ...(comments ? { comments } : {}),
  };
}

/**
 * A branch's pipeline a monitor reads: its tip and each status of it. A skipped job is no check; a job allowed to fail does not
 * fail the branch, as GitLab's pipeline passes with it.
 */
export async function monitoredGitLabBranch(api: Api, baseUrl: string, project: string, branch: string): Promise<MonitoredBranch> {
  const url = `${baseUrl}/${project}/-/commits/${branch}`;
  const tip = await api.branchTip(project, branch);
  if (!tip) return { url, state: 'not_found' };
  const checks = (await api.commitStatuses(project, tip)).flatMap((s) => {
    const state = jobState(s.status);
    if (state === 'unknown') return [];
    return [{ name: s.name, state: state === 'failing' && s.allowFailure ? 'passing' as const : state }];
  });
  return { url, state: 'found', head: tip, checks };
}

/** GitLab's deployment statuses in the words the deployment monitor knows: `created` waits, `blocked` waits, `running` runs. */
const STATUS: Record<string, string> = { created: 'queued', blocked: 'pending', running: 'in_progress', success: 'success', failed: 'failure' };

/** The deployments to an environment a monitor reads: the newest one, its commit and its status; `not_found`: no such project. */
export async function monitoredGitLabDeployment(api: Api, baseUrl: string, project: string, environment: string): Promise<MonitoredDeployment> {
  const url = `${baseUrl}/${project}/-/environments`;
  const d = await found(async () => ({ newest: await api.latestDeployment(project, environment) }));
  if (!d) return { url, state: 'not_found' };
  return { url, state: 'found', ...(d.newest ? { deployment: { id: d.newest.id, sha: d.newest.sha, status: STATUS[d.newest.status] ?? d.newest.status } } : {}) };
}
