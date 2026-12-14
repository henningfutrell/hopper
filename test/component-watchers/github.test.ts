// What the ledger-vs-GitHub watcher reads (issue #1077): the state of many issues and pull requests in one GraphQL call,
// each by its URL (`resource(url:)`), and the drift issue found by its drift key in its body.
import { describe, expect, it } from 'vitest';
import { BRANCHES_BATCH, branchesFrom, branchesQuery, driftIssueHit, driftSearchQuery, STATES_BATCH, statesFrom, statesQuery } from '../../src/component-watchers/github.ts';

describe('the batched state read', () => {
  it('asks for every URL in one query, each as a variable, never in the query text', () => {
    const q = statesQuery(['https://github.com/o/r/issues/1', 'https://github.com/o/r/pull/2']);
    expect(q.variables).toEqual({ u0: 'https://github.com/o/r/issues/1', u1: 'https://github.com/o/r/pull/2' });
    expect(q.query).toContain('i0: resource(url: $u0)');
    expect(q.query).toContain('i1: resource(url: $u1)');
    expect(q.query).not.toContain('github.com');
    expect(STATES_BATCH).toBeGreaterThan(1);
  });

  it('reads an issue and a pull request: the state, why an issue closed, and when it changed', () => {
    const urls = ['https://github.com/o/r/issues/1', 'https://github.com/o/r/pull/2', 'https://github.com/o/r/pull/3', 'https://github.com/o/r/issues/4'];
    const states = statesFrom(urls, {
      i0: { __typename: 'Issue', state: 'CLOSED', stateReason: 'COMPLETED', closedAt: '2026-10-13T10:00:00Z' },
      i1: { __typename: 'PullRequest', state: 'MERGED', merged: true, mergedAt: '2026-10-13T09:00:00Z', closedAt: '2026-10-13T09:00:00Z' },
      i2: { __typename: 'PullRequest', state: 'OPEN', merged: false, mergedAt: null, closedAt: null },
      i3: null,
    });
    expect([...states.values()]).toEqual([
      { url: urls[0], state: 'closed', stateReason: 'completed', changedAt: '2026-10-13T10:00:00Z' },
      { url: urls[1], state: 'merged', changedAt: '2026-10-13T09:00:00Z' },
      { url: urls[2], state: 'open' },
    ]);
  });
});

describe('the batched default branch read', () => {
  it('asks for every repository in one query, each owner and name a variable', () => {
    const q = branchesQuery(['o/a', 'p/b']);
    expect(q.variables).toEqual({ o0: 'o', n0: 'a', o1: 'p', n1: 'b' });
    expect(q.query).toContain('r0: repository(owner: $o0, name: $n0)');
    expect(q.query).toContain('statusCheckRollup');
    expect(q.query).not.toContain('"o"');
    expect(BRANCHES_BATCH).toBeGreaterThan(1);
  });

  it('reads each default branch head\'s commit time and its checks; a repository GitHub does not answer for is absent', () => {
    const heads = branchesFrom(['o/a', 'o/b', 'o/c', 'o/d'], {
      r0: { defaultBranchRef: { target: { committedDate: '2026-10-13T10:00:00Z', statusCheckRollup: { state: 'FAILURE' } } } },
      r1: { defaultBranchRef: { target: { committedDate: '2026-10-13T09:00:00Z', statusCheckRollup: null } } },
      r2: null,
      r3: { defaultBranchRef: null },
    });
    expect(heads).toEqual([
      { repo: 'o/a', committedAt: '2026-10-13T10:00:00Z', checks: 'failure' },
      { repo: 'o/b', committedAt: '2026-10-13T09:00:00Z' },
    ]);
  });
});

describe('the drift issue search (issue #3370)', () => {
  it('searches by the drift key line only, not by a label: intake changes a drift issue\'s labels', () => {
    const q = driftSearchQuery('ledger-github/issue_state');
    expect(q).toContain('is:issue is:open in:body "Drift key: ledger-github/issue_state"');
    expect(q).not.toContain('label:');
  });

  it('finds the issue a line of whose body is the drift key, not a pull request or an issue that only names the words', () => {
    const key = 'ledger-github/issue_state';
    const hit = driftIssueHit([
      { number: 1, html_url: 'u1', body: 'Drift key: ledger-github/issue_state', pull_request: {} },
      { number: 2, html_url: 'u2', body: 'the same drift as Drift key: ledger-github/issue_state, see there' },
      { number: 3, html_url: 'u3', body: 'A component watcher found drift.\n\nDrift key: ledger-github/issue_state' },
    ], key);
    expect(hit?.number).toBe(3);
    expect(driftIssueHit([{ number: 4, html_url: 'u4', body: 'Drift key: ledger-github/pull_request_state' }], key)).toBeUndefined();
  });
});
