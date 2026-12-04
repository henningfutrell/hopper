// What the `child-issue` stage runner (issue #3217 part 2) does on GitHub, with the connection of the person who began
// the instance's user (the account of the repository, issue #1448): file the stage's issue, labelled and assigned so
// Intake lists it as a request card (fileAssignedIssue, issue #1856); find an issue a send that got no answer made, by its
// post key (design.md "Posted once"); read whether an issue is open; and take a label off one, a compensation.
import { tokenCaller, type TokenSource } from './api.ts';
import { hasPostKey } from '../domain/post-key.ts';
import { fileAssignedIssue, type FiledIssue, type IssueToFile } from '../sources/github/http/file-issue.ts';
import { makeRequest, splitRepo, statusOf } from '../sources/github/http/http.ts';

/** An issue as the runner reads it: open or closed, why GitHub closed it, and its labels. */
export interface ChildIssueRead { state: 'open' | 'closed'; stateReason?: string; labels: string[] }

export interface ChildIssueGitHub {
  file(repo: string, issue: IssueToFile): Promise<FiledIssue>;
  /** The issue `login` made on `repo` since `since` whose text carries `postKey`; undefined: none. One page (100). */
  find(repo: string, postKey: string, since: string, login: string): Promise<{ number: number; url: string } | undefined>;
  read(repo: string, number: number): Promise<ChildIssueRead>;
  /** Takes `label` off the issue; a label it does not have is no failure. */
  unlabel(repo: string, number: number, label: string): Promise<void>;
}

interface RestIssue { number: number; html_url: string; state: string; state_reason?: string | null; body?: string | null; pull_request?: unknown; labels?: ({ name?: string } | string)[] }

export function createChildIssueGitHub(o: { apiUrl: string } & TokenSource): ChildIssueGitHub {
  const req = makeRequest(o.apiUrl, undefined, { kind: 'write' });
  const withToken = tokenCaller(o);
  const headers = (token: string) => ({ authorization: `token ${token}` });
  const failed = (what: string) => (err: unknown): Error => new Error(`GitHub answered ${statusOf(err) ?? 'no status'} to ${what}: ${(err as Error).message}`);
  return {
    file: (repo, issue) => withToken((token) => fileAssignedIssue(req, headers(token), repo, issue), failed(`a new issue on ${repo}`)),
    find: (repo, postKey, since, login) => withToken(async (token) => {
      const d = (await req('GET /repos/{owner}/{repo}/issues', { ...splitRepo(repo), creator: login, state: 'all', since, per_page: 100, headers: headers(token) })).data as RestIssue[];
      const i = d.find((x) => x.pull_request === undefined && hasPostKey(x.body, postKey));
      return i ? { number: i.number, url: i.html_url } : undefined;
    }, failed(`the issues of ${repo}`)),
    read: (repo, number) => withToken(async (token) => {
      const d = (await req('GET /repos/{owner}/{repo}/issues/{issue_number}', { ...splitRepo(repo), issue_number: number, headers: headers(token) })).data as RestIssue;
      const labels = (d.labels ?? []).map((l) => (typeof l === 'string' ? l : l.name ?? '')).filter((l) => l !== '');
      return { state: d.state === 'closed' ? 'closed' : 'open', ...(d.state_reason ? { stateReason: d.state_reason } : {}), labels };
    }, failed(`${repo}#${number}`)),
    unlabel: (repo, number, label) => withToken(async (token) => {
      try {
        await req('DELETE /repos/{owner}/{repo}/issues/{issue_number}/labels/{name}', { ...splitRepo(repo), issue_number: number, name: label, headers: headers(token) });
      } catch (err) {
        if (statusOf(err) !== 404) throw err;
      }
    }, failed(`the label ${label} of ${repo}#${number}`)),
  };
}
