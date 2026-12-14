// Issue #3330: a job's pull request merges on the landing branch, which closes no issue while the default branch is
// another, so its issue stays open with `hopper:done`. The GitHub source reads such an issue as ended; an open issue with
// no such label is not; a closed issue and a merged pull request read as before.
import { describe, expect, it } from 'vitest';
import type { GitHubIssue, NumberedPullRequest } from '../../src/sources/github/api.ts';
import { endedWatched } from '../../src/sources/github/watched.ts';

const issue = (o: Partial<GitHubIssue>): GitHubIssue => ({
  repo: 'octo/app', number: 30, url: 'https://github.com/octo/app/issues/30', title: 'Step one', body: '', author: 'someone', assignees: [], labels: [], state: 'open', updatedAt: '2026-12-09T15:00:00Z', ...o,
});
const ref = { kind: 'issue' as const, repo: 'octo/app', number: 30 };
const read = (i: GitHubIssue, pr?: NumberedPullRequest) => endedWatched({ pullRequest: async () => pr, getIssue: async () => i }, [ref]);

describe('an issue a wait or a dependency names, as the GitHub source reads it (issue #3330)', () => {
  it('open with hopper:done: ended, as done', async () => {
    expect(await read(issue({ labels: ['hopper', 'hopper:done'] }))).toEqual([{ ref, url: 'https://github.com/octo/app/issues/30', state: 'done' }]);
  });

  it('open with no hopper:done: not ended', async () => {
    expect(await read(issue({ labels: ['hopper', 'hopper:pr-ready'] }))).toEqual([]);
  });

  it('closed, or a merged pull request: as before', async () => {
    expect(await read(issue({ state: 'closed', closedAt: '2026-12-09T16:05:00Z', labels: ['hopper:done'] }))).toEqual([{ ref, url: 'https://github.com/octo/app/issues/30', state: 'closed', at: '2026-12-09T16:05:00Z' }]);
    const pr: NumberedPullRequest = { url: 'https://github.com/octo/app/pull/30', createdAt: '2026-12-09T15:00:00Z', isDraft: false, conflicting: false, state: 'merged', mergedAt: '2026-12-09T15:26:00Z' };
    expect(await read(issue({}), pr)).toEqual([{ ref, url: pr.url, state: 'merged', at: '2026-12-09T15:26:00Z' }]);
  });
});
