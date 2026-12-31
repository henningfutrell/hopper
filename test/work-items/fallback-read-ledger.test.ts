// The fallback read over the ledger in the database (issue #3569): a done or partly done item whose issue closed with no
// delivery the hopper heard is reconciled with GitHub by the read, also long after its job ended; a read again records
// nothing more and queues no job; an issue that is open on GitHub, or reopened, stays open in the ledger.
import { describe, expect, it } from 'vitest';
import type { GitHubItemState } from '../../src/domain/drift.ts';
import type { JobSourceRef } from '../../src/domain/types.ts';
import { createLedgerFallbackRead } from '../../src/work-items/fallback-read.ts';
import { fixedClock, spec, useTempStore } from '../store/helpers.ts';

const t = useTempStore();
const NOW = '2026-12-31T12:00:00.000Z';
const LONG_AGO = '2026-10-17T10:00:00.000Z';
const url = (n: number) => `https://github.com/o/r/issues/${n}`;
const pr = (n: number) => `https://github.com/o/r/pull/${n}`;
const ref = (n: number): JobSourceRef => ({ source: 'github', kind: 'github', key: url(n), repo: 'o/r', number: n });
const at = (base: string, m: number) => new Date(Date.parse(base) + m * 60_000).toISOString();

describe('the fallback read reconciles done and partly done items with GitHub', () => {
  it('records a missed close once, long after the job ended; open and reopened issues stay open; no job runs again', async () => {
    const store = t.open(t.url(), fixedClock(NOW));
    // 1: done, and 2: partly done, long ago, their issues read open; both closed on GitHub with no delivery heard.
    // 3: done, its issue open on GitHub. 4: done, its issue closed and then reopened, as deliveries said, and open on GitHub.
    const item = (n: number, base: string, finished: Record<string, unknown>, merged: Record<string, unknown>) => {
      const job = store.jobs.create(spec, 50, ref(n));
      store.events.append({ type: 'job.queued', jobId: job.id, data: { spec, priority: 50 }, at: base });
      store.events.append({ type: 'job.finished', jobId: job.id, data: finished, at: at(base, 1) });
      store.events.append({ type: 'job.pull_request_merged', jobId: job.id, data: merged, at: at(base, 2) });
      store.issueGraph.record(url(n), { nodes: [{ id: url(n), kind: 'issue', attrs: { state: 'OPEN' } }], edges: [] }, at(base, 3));
    };
    item(1, LONG_AGO, { result: 'pull request ready for review' }, { pullRequest: pr(11), part: false });
    item(2, LONG_AGO, { result: 'partly done', partlyDone: pr(12) }, { pullRequest: pr(12), part: true });
    item(3, LONG_AGO, { result: 'pull request ready for review' }, { pullRequest: pr(13), part: false });
    item(4, LONG_AGO, { result: 'pull request ready for review' }, { pullRequest: pr(14), part: false });
    store.events.append({ type: 'work_item.issue_closed', data: { key: url(4), reason: 'completed', via: 'delivery' }, at: at(LONG_AGO, 10) });
    store.events.append({ type: 'work_item.issue_reopened', data: { key: url(4), via: 'delivery' }, at: at(LONG_AGO, 20) });
    expect(store.workItems.get(url(1))).toMatchObject({ state: 'done', issueState: 'open' });
    expect(store.workItems.get(url(2))).toMatchObject({ state: 'partly_done', issueState: 'open' });

    const github: GitHubItemState[] = [
      { url: url(1), state: 'closed', stateReason: 'completed', changedAt: at(LONG_AGO, 60) },
      { url: url(2), state: 'closed', stateReason: 'completed', changedAt: at(LONG_AGO, 60) },
      { url: url(3), state: 'open' },
      { url: url(4), state: 'open' },
    ];
    const asked: string[][] = [];
    const read = createLedgerFallbackRead({
      ledger: store.workItems, events: store.events, now: () => NOW, log: () => undefined,
      github: () => ({ states: async (urls) => { asked.push([...urls]); return new Map(github.filter((s) => urls.includes(s.url)).map((s) => [s.url, s])); } }),
    });
    const jobs = () => store.jobs.list({}).map((j) => [j.id, j.status]);
    const before = jobs();

    // A round, not the first read: the done item long done is read once it is quiet, as the partly done one.
    expect(await read.readOnce()).toBe(2);
    expect(asked[0]).toEqual(expect.arrayContaining([url(1), url(2), url(3), url(4)]));
    expect(store.workItems.get(url(1))).toMatchObject({ state: 'done', issueState: 'closed', issueReason: 'completed' });
    expect(store.workItems.get(url(2))).toMatchObject({ state: 'done', issueState: 'closed', issueReason: 'completed' });
    expect(store.workItems.get(url(3))).toMatchObject({ state: 'done', issueState: 'open' });
    expect(store.workItems.get(url(4))).toMatchObject({ state: 'done', issueState: 'open' });

    // Again, and the first read of a start: nothing more is recorded, and no job is queued or changed.
    expect(await read.readOnce(true)).toBe(0);
    expect(await read.resync()).toBe(0);
    expect(jobs()).toEqual(before);
    expect(store.events.recent(100, ['job.queued']).length).toBe(4);
    // A rebuild keeps what the read recorded, though the graph read the issues open before.
    store.workItems.rebuild();
    expect(store.workItems.get(url(1))).toMatchObject({ issueState: 'closed' });
    expect(store.workItems.get(url(2))).toMatchObject({ issueState: 'closed' });
    expect(store.workItems.get(url(4))).toMatchObject({ issueState: 'open' });
    store.close();
  });
});
