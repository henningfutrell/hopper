// The ledger's re-read of pull request states (issue #3406): the fallback read also reads the pull request of each item
// the ledger-vs-GitHub watcher reads, not in PR open, and records GitHub's state where the ledger holds another. The
// ledger takes it, so `pull_request_state` drift clears at the next start, the next read or a resync. GitHub wins.
import { describe, expect, it } from 'vitest';
import { ledgerGitHubDrift, type GitHubItemState } from '../../src/domain/drift.ts';
import { pullRequestReadEvent, pullRequestReadPick } from '../../src/domain/pull-request-read.ts';
import type { NewEvent } from '../../src/domain/types.ts';
import { applyEvent, type WorkItem } from '../../src/domain/work-items.ts';
import { createLedgerFallbackRead } from '../../src/work-items/fallback-read.ts';

const NOW = '2026-12-14T12:00:00.000Z';
const OLD = '2026-12-14T10:00:00.000Z';
const NEW = '2026-12-14T11:55:00.000Z';
const QUIET = 30 * 60_000;
const issue = (n: number) => `https://github.com/o/r/issues/${n}`;
const pull = (n: number) => `https://github.com/o/r/pull/${n}`;

const item = (n: number, state: WorkItem['state'], eventAt: string, extra: Partial<WorkItem> = {}): WorkItem => ({
  key: issue(n), state, stateSince: eventAt, eventState: state, eventAt, keptWork: [], version: 1, pullRequest: pull(n), pullRequestState: 'open', ...extra,
});
const read = (n: number, state: GitHubItemState['state'], changedAt?: string): GitHubItemState => ({ url: pull(n), state, ...(changedAt ? { changedAt } : {}) });

describe('which pull requests the re-read reads', () => {
  it('of items the watcher reads, not in PR open, with a GitHub pull request in a state, quiet; the longest unread first', () => {
    const items = [
      item(1, 'failed', OLD), item(2, 'done', OLD), item(3, 'pr_open', OLD), item(4, 'working', OLD), item(5, 'failed', NEW),
      item(6, 'blocked', OLD, { pullRequestState: undefined }), item(7, 'dropped', OLD, { pullRequest: 'direct:x' }),
      // Done more than a week ago: the watcher does not read it either.
      item(8, 'done', '2026-12-01T00:00:00.000Z'),
    ];
    expect(pullRequestReadPick(items, new Map(), NOW, { quietMs: QUIET, limit: 50 })).toEqual([pull(1), pull(2)]);
    const lastRead = new Map([[pull(1), NEW], [pull(2), '2026-12-14T11:00:00.000Z']]);
    expect(pullRequestReadPick(items, lastRead, NOW, { quietMs: QUIET, limit: 50 })).toEqual([pull(2)]);
    expect(pullRequestReadPick(items, new Map(), NOW, { quietMs: QUIET, limit: 1 })).toEqual([pull(1)]);
    // The first read reads every one, quiet or not.
    expect(pullRequestReadPick(items, new Map(), NOW, { quietMs: 0, limit: Infinity })).toEqual([pull(1), pull(2), pull(5)]);
  });
});

describe('the event of a pull request read', () => {
  it('records GitHub\'s state where the ledger holds another, an abandoned one as closed', () => {
    expect(pullRequestReadEvent(item(1, 'failed', OLD), read(1, 'merged', OLD), NOW)).toEqual({
      type: 'work_item.pull_request_read', data: { key: issue(1), pullRequest: pull(1), state: 'merged', via: 'read' },
    });
    expect(pullRequestReadEvent(item(1, 'done', OLD), read(1, 'open'), NOW)).toEqual(undefined);
    expect(pullRequestReadEvent(item(1, 'dropped', OLD, { pullRequestState: 'abandoned' }), read(1, 'closed', OLD), NOW)).toEqual(undefined);
  });

  it('records nothing while a job or a person acts on the item, in PR open, for another pull request, or within the grace', () => {
    expect(pullRequestReadEvent(item(1, 'working', OLD), read(1, 'merged', OLD), NOW)).toEqual(undefined);
    expect(pullRequestReadEvent(item(1, 'pr_open', OLD), read(1, 'merged', OLD), NOW)).toEqual(undefined);
    expect(pullRequestReadEvent(item(1, 'failed', OLD), read(2, 'merged', OLD), NOW)).toEqual(undefined);
    expect(pullRequestReadEvent(item(1, 'failed', OLD), read(1, 'merged', NEW), NOW)).toEqual(undefined);
  });
});

describe('the ledger folds a pull request read', () => {
  const fold = (i: WorkItem, data: Record<string, unknown>) => applyEvent(i, { type: 'work_item.pull_request_read', at: NOW, data: { key: i.key, via: 'read', ...data } }, i.key);

  it('takes GitHub\'s state of its pull request: a merge makes the item done, unless it is partly done', () => {
    expect(fold(item(1, 'failed', OLD), { pullRequest: pull(1), state: 'merged' })).toMatchObject({ state: 'done', pullRequestState: 'merged', eventAt: OLD });
    expect(fold(item(1, 'partly_done', OLD), { pullRequest: pull(1), state: 'merged' })).toMatchObject({ state: 'partly_done', pullRequestState: 'merged' });
    expect(fold(item(1, 'done', OLD), { pullRequest: pull(1), state: 'closed' })).toMatchObject({ state: 'done', pullRequestState: 'closed' });
  });

  it('moves nothing while a job or a person acts on the item, in PR open, for another pull request, or with the state it holds', () => {
    expect(fold(item(1, 'working', OLD), { pullRequest: pull(1), state: 'merged' })).toEqual(undefined);
    expect(fold(item(1, 'pr_open', OLD), { pullRequest: pull(1), state: 'merged' })).toEqual(undefined);
    expect(fold(item(1, 'failed', OLD), { pullRequest: pull(2), state: 'merged' })).toEqual(undefined);
    expect(fold(item(1, 'dropped', OLD, { pullRequestState: 'abandoned' }), { pullRequest: pull(1), state: 'closed' })).toEqual(undefined);
    expect(fold(item(1, 'failed', OLD), { pullRequest: pull(1), state: 'nonsense' })).toEqual(undefined);
  });
});

describe('the fallback read clears pull_request_state drift (issue #3406)', () => {
  function setUp(items: WorkItem[], states: GitHubItemState[]) {
    const appended: NewEvent[] = [];
    const asked: string[][] = [];
    const fallback = createLedgerFallbackRead({
      ledger: { list: (f) => items.filter((i) => !f?.state || f.state.includes(i.state)) },
      events: { append: (e) => { appended.push(e); } },
      github: () => ({ states: async (urls) => { asked.push([...urls]); return new Map(states.filter((s) => urls.includes(s.url)).map((s) => [s.url, s])); } }),
      now: () => NOW,
      log: () => undefined,
    });
    return { fallback, appended, asked };
  }

  it('a resync reads every such pull request, records GitHub\'s state, and the watcher then finds no drift', async () => {
    // Three items the ledger holds wrong, as on a live hopper: each its pull request's state differs from GitHub's.
    const items = [
      item(1, 'done', NEW, { pullRequestState: 'open' }),
      item(2, 'failed', NEW, { pullRequestState: 'closed' }),
      item(3, 'dropped', NEW, { pullRequestState: 'open' }),
    ];
    const github = [read(1, 'merged', OLD), read(2, 'merged', OLD), read(3, 'closed', OLD)];
    const reads = new Map(github.map((r) => [r.url, r]));
    expect(ledgerGitHubDrift(items, reads, NOW, 0).map((d) => [d.kind, d.items.length])).toEqual([['pull_request_state', 2], ['failed_but_finished', 1]]);
    const { fallback, appended, asked } = setUp(items, github);
    // Not quiet: a read on the interval reads none of them; the resync, as the read at a start, reads them all.
    expect(await fallback.readOnce()).toBe(0);
    expect(await fallback.resync()).toBe(3);
    // Their issues too: the fake GitHub says nothing of them, so nothing is recorded for an issue.
    expect(asked).toEqual([[issue(2), issue(3), pull(1), pull(2), pull(3)]]);
    expect(appended.map((e) => [e.type, e.data.pullRequest, e.data.state])).toEqual([
      ['work_item.pull_request_read', pull(1), 'merged'], ['work_item.pull_request_read', pull(2), 'merged'], ['work_item.pull_request_read', pull(3), 'closed'],
    ]);
    const after = items.map((i, n) => applyEvent(i, { ...appended[n]!, at: NOW }, i.key)!);
    expect(after.map((i) => i.state)).toEqual(['done', 'done', 'dropped']);
    expect(ledgerGitHubDrift(after, reads, NOW, 0)).toEqual([]);
  });

  it('an issue and a pull request of one item are read in the same call; a pull request that agrees records nothing', async () => {
    const items = [item(1, 'failed', OLD, { pullRequestState: 'closed' })];
    const { fallback, appended, asked } = setUp(items, [{ url: issue(1), state: 'open' }, read(1, 'closed', OLD)]);
    expect(await fallback.readOnce()).toBe(0);
    expect(asked).toEqual([[issue(1), pull(1)]]);
    expect(appended).toEqual([]);
  });
});
