// The close of a done item's open issue once its merge landed (issue #3589), over the ledger in the database: the ledger's
// fallback read closes the issue of a done item whose merged pull request did not close it — a pull request with no closing
// keyword, or one on the landing branch that reached the tested branch by a batch run made by hand —, comments with the
// pull request's link once, and records the close on the job. A part, a merge not yet on the tested branch, and an item
// done only a moment ago stay open.
import { describe, expect, it } from 'vitest';
import type { GitHubItemState } from '../../src/domain/drift.ts';
import type { LandingBatchRepo } from '../../src/domain/landing-batches.ts';
import type { JobSourceRef } from '../../src/domain/types.ts';
import { createLedgerFallbackRead } from '../../src/work-items/fallback-read.ts';
import { landedCloseComment, type LandedCloseGitHub } from '../../src/work-items/landed-close.ts';
import { fixedClock, spec, useTempStore } from '../store/helpers.ts';

const t = useTempStore();
const NOW = '2026-12-31T12:00:00.000Z';
const EARLIER = '2026-12-31T09:00:00.000Z';
const url = (repo: string, n: number) => `https://github.com/${repo}/issues/${n}`;
const pr = (repo: string, n: number) => `https://github.com/${repo}/pull/${n}`;
const at = (base: string, m: number) => new Date(Date.parse(base) + m * 60_000).toISOString();

/** GitHub's state of an issue (open) or a pull request (merged). */
const stateOf = (u: string): GitHubItemState => ({ url: u, state: u.includes('/pull/') ? 'merged' : 'open' });

interface FakePull { body: string; mergeSha: string }

function fakeGitHub(pulls: Record<string, FakePull>, onTested: Set<string>) {
  const closed: string[] = [];
  const comments = new Map<string, string[]>();
  const gh: LandedCloseGitHub = {
    pullRequest: async (repo, n) => { const p = pulls[pr(repo, n)]!; return { merged: true, body: p.body, headRef: `issue-${n}`, mergeSha: p.mergeSha }; },
    onBranch: async (_repo, branch, sha) => branch === 'dev' && onTested.has(sha),
    closeAsCompleted: async (repo, n) => { closed.push(url(repo, n)); },
    comments: async (repo, n) => comments.get(url(repo, n)) ?? [],
    comment: async (repo, n, body) => { comments.set(url(repo, n), [...(comments.get(url(repo, n)) ?? []), body]); },
  };
  return { gh, closed, comments };
}

describe('the fallback read closes a done item\'s open issue once its merge landed', () => {
  it('closes it with one comment that names the pull request, on the job; a part, an unlanded merge and a fresh one stay open', async () => {
    const store = t.open(t.url(), fixedClock(NOW));
    const jobOf = new Map<string, string>();
    const item = (repo: string, n: number, base: string) => {
      const ref: JobSourceRef = { source: 'github', kind: 'github', key: url(repo, n), repo, number: n };
      const job = store.jobs.create(spec, 50, ref);
      jobOf.set(url(repo, n), job.id);
      store.events.append({ type: 'job.queued', jobId: job.id, data: { spec, priority: 50 }, at: base });
      store.events.append({ type: 'job.finished', jobId: job.id, data: { result: 'pull request ready for review' }, at: at(base, 1) });
      store.events.append({ type: 'job.pull_request_merged', jobId: job.id, data: { pullRequest: pr(repo, n + 100), part: false }, at: at(base, 2) });
      store.issueGraph.record(url(repo, n), { nodes: [{ id: url(repo, n), kind: 'issue', attrs: { state: 'OPEN' } }], edges: [] }, at(base, 3));
    };
    // o/r has no landing batches. 1: merged with no closing keyword. 2: a part. 3: done a moment ago.
    item('o/r', 1, EARLIER);
    item('o/r', 2, EARLIER);
    item('o/r', 3, at(NOW, -5));
    // o/l has landing batches into `dev`. 4: its merge is on `dev` (a batch run made by hand). 5: not on `dev` yet.
    item('o/l', 4, EARLIER);
    item('o/l', 5, EARLIER);
    for (const n of [1, 2, 3, 4, 5]) expect(store.workItems.get(url(n < 4 ? 'o/r' : 'o/l', n))).toMatchObject({ state: 'done', issueState: 'open' });

    const { gh, closed, comments } = fakeGitHub({
      [pr('o/r', 101)]: { body: 'Fixes the parser.', mergeSha: 'a'.repeat(40) },
      [pr('o/r', 102)]: { body: 'Part of #2', mergeSha: 'b'.repeat(40) },
      [pr('o/r', 103)]: { body: 'Fixes the lexer.', mergeSha: 'c'.repeat(40) },
      [pr('o/l', 104)]: { body: 'Closes #4', mergeSha: 'd'.repeat(40) },
      [pr('o/l', 105)]: { body: 'Closes #5', mergeSha: 'e'.repeat(40) },
    }, new Set(['d'.repeat(40)]));
    const landing: Record<string, LandingBatchRepo> = { 'o/l': { tested: 'dev', landing: 'main', everyMerges: 5, everyMinutes: 60 } };
    const read = createLedgerFallbackRead({
      ledger: store.workItems, events: store.events, now: () => NOW, log: () => undefined,
      github: () => ({ states: async (urls) => new Map(urls.filter((u) => !closed.includes(u)).map((u) => [u, stateOf(u)])) }),
      landedClose: () => ({ github: gh, landing: (repo) => landing[repo] }),
    });

    expect(await read.readOnce(true)).toBe(2);
    expect(closed.sort()).toEqual([url('o/l', 4), url('o/r', 1)]);
    expect(comments.get(url('o/r', 1))).toEqual([landedCloseComment(pr('o/r', 101))]);
    expect(comments.get(url('o/l', 4))).toEqual([landedCloseComment(pr('o/l', 104))]);
    expect(store.workItems.get(url('o/r', 1))).toMatchObject({ state: 'done', issueState: 'closed', issueReason: 'completed' });
    for (const [repo, n] of [['o/r', 2], ['o/r', 3], ['o/l', 5]] as const) expect(store.workItems.get(url(repo, n))).toMatchObject({ issueState: 'open' });
    // On the job: the close, with the pull request it landed by.
    const onJob = store.events.recent(100, ['work_item.issue_closed']).find((e) => e.jobId === jobOf.get(url('o/r', 1)));
    expect(onJob?.data).toEqual({ key: url('o/r', 1), reason: 'completed', via: 'landing', pullRequest: pr('o/r', 101) });

    // Read again: nothing more is closed or said.
    expect(await read.readOnce(true)).toBe(0);
    expect(closed.length).toBe(2);
    expect(comments.get(url('o/r', 1))?.length).toBe(1);
    store.close();
  });

  it('closes a stale issue whose comment a failed close left, with no second comment', async () => {
    const store = t.open(t.url(), fixedClock(NOW));
    const ref: JobSourceRef = { source: 'github', kind: 'github', key: url('o/r', 7), repo: 'o/r', number: 7 };
    const job = store.jobs.create(spec, 50, ref);
    store.events.append({ type: 'job.queued', jobId: job.id, data: { spec, priority: 50 }, at: EARLIER });
    store.events.append({ type: 'job.finished', jobId: job.id, data: { result: 'pull request ready for review' }, at: at(EARLIER, 1) });
    store.events.append({ type: 'job.pull_request_merged', jobId: job.id, data: { pullRequest: pr('o/r', 107), part: false }, at: at(EARLIER, 2) });
    store.issueGraph.record(url('o/r', 7), { nodes: [{ id: url('o/r', 7), kind: 'issue', attrs: { state: 'OPEN' } }], edges: [] }, at(EARLIER, 3));
    const { gh, closed, comments } = fakeGitHub({ [pr('o/r', 107)]: { body: 'Fixes it.', mergeSha: 'f'.repeat(40) } }, new Set());
    comments.set(url('o/r', 7), [landedCloseComment(pr('o/r', 107))]);
    const read = createLedgerFallbackRead({
      ledger: store.workItems, events: store.events, now: () => NOW, log: () => undefined,
      github: () => ({ states: async (urls) => new Map(urls.filter((u) => !closed.includes(u)).map((u) => [u, stateOf(u)])) }),
      landedClose: () => ({ github: gh, landing: () => undefined }),
    });
    expect(await read.resync()).toBe(1);
    expect(closed).toEqual([url('o/r', 7)]);
    expect(comments.get(url('o/r', 7))?.length).toBe(1);
    store.close();
  });
});
