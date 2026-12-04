// What a `ui-audit` source asks GitHub (issue #3232 part 4, design.md "UI audit loop"), with the user's own connected
// account, through `makeRequest`, so the shared rate limiter paces every call: the issue, open or closed, that holds a
// finding's marker — found by the marker's id in its body, then checked by the whole marker line —, and a new issue.
import type { ConnectedAccountTokens } from '../domain/ports.ts';
import type { ConnectedAccountKey } from '../domain/types.ts';
import { findingMarkerId, holdsFinding, type UiFindingIssues } from '../domain/ui-audit-issues.ts';
import { tokenCaller } from '../github-proxy/index.ts';
import { makeRequest, splitRepo, statusOf } from './github/http/http.ts';

/** How many search hits one finding's look reads: the marker id is unique, so a few is plenty. */
const SEARCH_LIMIT = 20;

export function createUiFindingIssues(o: { accounts: ConnectedAccountTokens; key: ConnectedAccountKey }): UiFindingIssues {
  const withToken = tokenCaller({ token: () => o.accounts.token(o.key), renew: (refused) => o.accounts.renew(o.key, refused) });
  // The API base is read at each call: the account's provider may be set after the source starts.
  const req = (kind: 'reconcile' | 'write') => makeRequest(o.accounts.endpoints(o.key).apiUrl, undefined, { kind });
  const failed = (what: string) => (err: unknown): Error => {
    const e = err as { message?: unknown; response?: { data?: { message?: unknown } } };
    const message = typeof e.response?.data?.message === 'string' ? e.response.data.message : String(e.message ?? err);
    return new Error(`GitHub answered ${statusOf(err) ?? 'no status'} to ${what}: ${message}`);
  };
  const headers = (token: string) => ({ authorization: `token ${token}` });
  return {
    account: () => o.accounts.account(o.key),
    find: (repo, key) => withToken(async (token) => {
      // No `is:open`: a closed issue of the finding is the finding's too, so it is never filed again.
      const q = `repo:${repo} is:issue in:body "${findingMarkerId(key)}"`;
      const d = (await req('reconcile')('GET /search/issues', { q, per_page: SEARCH_LIMIT, headers: headers(token) })).data as { items: { number: number; html_url: string; body?: string | null; pull_request?: unknown }[] };
      const hit = d.items.find((i) => i.pull_request === undefined && holdsFinding(i.body ?? '', key));
      return hit ? { number: hit.number, url: hit.html_url } : undefined;
    }, failed(`the search of ${repo}`)),
    file: (repo, issue) => withToken(async (token) => {
      const d = (await req('write')('POST /repos/{owner}/{repo}/issues', { ...splitRepo(repo), ...issue, headers: headers(token) })).data as { number: number; html_url: string };
      return { number: d.number, url: d.html_url };
    }, failed(`a new issue on ${repo}`)),
  };
}
