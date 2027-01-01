// The GitHub calls of the close of a landed item's open issue (issue #3589, landed-close.ts), with the user's own GitHub
// connection: a pull request read, a compare of a branch with a commit, the issue's close as completed, its comments read
// and one comment posted. Reconcile calls through the shared rate limiter (issue #985), as the component watchers'.
import { tokenCaller, type TokenSource } from '../github-proxy/index.ts';
import { makeRequest, paginate, splitRepo, statusOf } from '../sources/github/http/http.ts';
import type { LandedCloseGitHub } from './landed-close.ts';

export function createLandedCloseGitHub(o: { apiUrl: string } & TokenSource): LandedCloseGitHub {
  const req = makeRequest(o.apiUrl, undefined, { kind: 'reconcile' });
  const withToken = tokenCaller(o);
  const failed = (what: string) => (err: unknown): Error => new Error(`GitHub answered ${statusOf(err) ?? 'no status'} to ${what}: ${(err as Error).message}`);
  const headers = (token: string) => ({ authorization: `token ${token}` });
  return {
    pullRequest: (repo, number) => withToken(async (token) => {
      const d = (await req('GET /repos/{owner}/{repo}/pulls/{pull_number}', { ...splitRepo(repo), pull_number: number, headers: headers(token) })).data as
        { merged: boolean; body: string | null; head: { ref: string }; merge_commit_sha: string | null };
      return { merged: d.merged, body: d.body ?? '', headRef: d.head.ref, ...(d.merged && d.merge_commit_sha ? { mergeSha: d.merge_commit_sha } : {}) };
    }, failed(`${repo}#${number}`)),
    onBranch: (repo, branch, sha) => withToken(async (token) => {
      const d = (await req('GET /repos/{owner}/{repo}/compare/{basehead}', { ...splitRepo(repo), basehead: `${branch}...${sha}`, per_page: 1, headers: headers(token) })).data as { ahead_by: number };
      return d.ahead_by === 0;
    }, failed(`the compare of ${branch} with ${sha.slice(0, 12)} on ${repo}`)),
    closeAsCompleted: (repo, number) => withToken(async (token) => {
      await req('PATCH /repos/{owner}/{repo}/issues/{issue_number}', { ...splitRepo(repo), issue_number: number, state: 'closed', state_reason: 'completed', headers: headers(token) });
    }, failed(`the close of ${repo}#${number}`)),
    comments: (repo, number) => withToken(async (token) => (await paginate(req, 'GET /repos/{owner}/{repo}/issues/{issue_number}/comments',
      { ...splitRepo(repo), issue_number: number, per_page: 100 }, `token ${token}`, (d) => d as { body?: string | null }[])).map((c) => c.body ?? ''),
    failed(`the comments of ${repo}#${number}`)),
    comment: (repo, number, body) => withToken(async (token) => {
      await req('POST /repos/{owner}/{repo}/issues/{issue_number}/comments', { ...splitRepo(repo), issue_number: number, body, headers: headers(token) });
    }, failed(`a comment on ${repo}#${number}`)),
  };
}
