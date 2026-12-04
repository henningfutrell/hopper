// Issue #1694 part 2: a wait on a pull request's checks is tested on its checks. The GitHub source reads the pull request by
// its number: its state, its checks and its last push; a number that names no pull request is `not_found`.
import { describe, expect, it } from 'vitest';
import { GitHubApiError, type NumberedPullRequest } from '../../src/sources/github/api.ts';
import { monitoredIssue, monitoredPullRequest, waitedChecks, waitedReviews } from '../../src/sources/github/watched.ts';

const PR: NumberedPullRequest = { url: 'https://github.com/octo/tools/pull/8', createdAt: '2026-10-17T09:00:00Z', isDraft: false, conflicting: false, state: 'open', checks: 'pending', headCommittedAt: '2026-10-17T09:30:00Z' };

describe('a pull request\'s checks, as the GitHub source reads them (waitedChecks)', () => {
  it('its state, its checks and its last push', async () => {
    expect(await waitedChecks({ pullRequest: async () => PR }, 'octo/tools', 8)).toEqual({ url: PR.url, state: 'open', checks: 'pending', headCommittedAt: '2026-10-17T09:30:00Z' });
    expect(await waitedChecks({ pullRequest: async () => ({ ...PR, state: 'merged', checks: undefined }) }, 'octo/tools', 8)).toEqual({ url: PR.url, state: 'merged', headCommittedAt: '2026-10-17T09:30:00Z' });
  });

  it('a number that is no pull request, or that GitHub does not know: not_found; any other error throws', async () => {
    expect(await waitedChecks({ pullRequest: async () => undefined }, 'octo/tools', 8)).toEqual({ url: 'https://github.com/octo/tools/pull/8', state: 'not_found' });
    expect(await waitedChecks({ pullRequest: async () => { throw new GitHubApiError('Not Found', true, 404); } }, 'octo/tools', 8)).toMatchObject({ state: 'not_found' });
    await expect(waitedChecks({ pullRequest: async () => { throw new GitHubApiError('rate limited', false, 429); } }, 'octo/tools', 8)).rejects.toThrow('rate limited');
  });
});

describe('a pull request\'s reviews, as the GitHub source reads them (waitedReviews, part 3)', () => {
  const reviews = [{ state: 'approved', submittedAt: '2026-10-17T10:05:00Z' }];
  it('its state and its reviews', async () => {
    expect(await waitedReviews({ pullRequest: async () => PR, pullRequestReviews: async () => reviews }, 'octo/tools', 8)).toEqual({ url: PR.url, state: 'open', reviews });
  });

  it('a number that is no pull request: not_found; GitHub with no reviews read: none read', async () => {
    expect(await waitedReviews({ pullRequest: async () => undefined, pullRequestReviews: async () => reviews }, 'octo/tools', 8)).toEqual({ url: 'https://github.com/octo/tools/pull/8', state: 'not_found' });
    expect(await waitedReviews({ pullRequest: async () => PR }, 'octo/tools', 8)).toEqual({ url: PR.url, state: 'open' });
    await expect(waitedReviews({ pullRequest: async () => PR, pullRequestReviews: async () => { throw new GitHubApiError('rate limited', false, 429); } }, 'octo/tools', 8)).rejects.toThrow('rate limited');
  });
});

describe('a pull request a wake-on-change monitor reads (monitoredPullRequest, issue #3175)', () => {
  const reviews = [{ state: 'commented', submittedAt: '2026-10-17T10:05:00Z' }];
  it('its state, draft, merge conflicts, checks, last push and reviews', async () => {
    expect(await monitoredPullRequest({ pullRequest: async () => ({ ...PR, isDraft: true, conflicting: true }), pullRequestReviews: async () => reviews }, 'octo/tools', 8)).toEqual({
      url: PR.url, state: 'open', draft: true, conflicting: true, checks: 'pending', headCommittedAt: '2026-10-17T09:30:00Z', reviews,
    });
  });

  it('a number that is no pull request: not_found; an ended one is not asked for its reviews', async () => {
    expect(await monitoredPullRequest({ pullRequest: async () => undefined, pullRequestReviews: async () => reviews }, 'octo/tools', 8)).toEqual({ url: 'https://github.com/octo/tools/pull/8', state: 'not_found' });
    expect(await monitoredPullRequest({ pullRequest: async () => ({ ...PR, state: 'merged' }), pullRequestReviews: async () => { throw new Error('not asked'); } }, 'octo/tools', 8)).toMatchObject({ state: 'merged' });
    expect(await monitoredPullRequest({ pullRequest: async () => PR }, 'octo/tools', 8)).not.toHaveProperty('reviews');
  });
});

describe('an issue a wake-on-change monitor reads (monitoredIssue, issue #3175 part 2)', () => {
  const issue = { repo: 'octo/tools', number: 12, url: 'https://github.com/octo/tools/issues/12', title: 'A bug', body: 'It breaks.', author: 'a', assignees: ['b'], labels: ['bug'], state: 'open' as const, updatedAt: '2026-10-17T09:00:00Z' };
  const comments = [{ id: 5, author: 'c', body: 'x', createdAt: '2026-10-17T10:00:00Z', url: 'u' }];
  it('its state, title, body, labels, assignees and comments (ids and times only)', async () => {
    expect(await monitoredIssue({ getIssue: async () => issue, listComments: async () => comments }, 'octo/tools', 12)).toEqual({
      url: issue.url, state: 'open', title: 'A bug', body: 'It breaks.', labels: ['bug'], assignees: ['b'], comments: [{ id: 5, createdAt: '2026-10-17T10:00:00Z' }],
    });
  });

  it('a number GitHub does not know: not_found; a closed one is not asked for its comments; another error is thrown', async () => {
    const gone = async () => { throw new GitHubApiError('Not Found', true, 404); };
    expect(await monitoredIssue({ getIssue: gone, listComments: async () => comments }, 'octo/tools', 12)).toEqual({ url: 'https://github.com/octo/tools/issues/12', state: 'not_found' });
    expect(await monitoredIssue({ getIssue: async () => ({ ...issue, state: 'closed', stateReason: 'not_planned' }), listComments: async () => { throw new Error('not asked'); } }, 'octo/tools', 12)).toMatchObject({ state: 'closed', stateReason: 'not_planned' });
    await expect(monitoredIssue({ getIssue: async () => { throw new GitHubApiError('rate limited', false, 429); }, listComments: async () => comments }, 'octo/tools', 12)).rejects.toThrow('rate limited');
  });
});
