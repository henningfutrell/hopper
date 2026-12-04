// A joined job's item in the item saga, in the database (issue #3164 part 13): the ledger folds the end of a join into the
// joined item, which then follows the item of the job it joined, in the transaction of each event that moves that item and
// of each read of its pull request; a rebuild replays the same rows, and a new job of the joined item ends the follow.
//
// Feature: the ledger keeps a joined item with the item it joined
//   Scenario: a Signal joined into a GitHub issue's job
//     Given job B of a GitHub issue finished with its pull request open, and a Signal's job joined into B
//     When the join ends finished
//     Then the Signal's item is in PR open on B's pull request, not blocked
//     And when B's pull request merges, both items are done
//     And a rebuild gives the same rows
//   Scenario: the item it joined is blocked
//     Given B finished naming no pull request
//     Then the joined item waits on the work it joined, and moves to PR open when B's pull request is seen
import { describe, expect, it } from 'vitest';
import type { JobSourceRef } from '../../src/domain/types.ts';
import { FOLLOW_WAIT } from '../../src/domain/work-items.ts';
import { spec, useTempStore } from './helpers.ts';

const t = useTempStore();
const K = 'https://github.com/o/r/issues/7';
const J = 'signed-webhook:alerts:a-1';
const PR = 'https://github.com/o/r/pull/9';
const github: JobSourceRef = { source: 'github', kind: 'github', key: K, repo: 'o/r', number: 7 };
const signal: JobSourceRef = { source: 'alerts', kind: 'signed-webhook', key: J };

type Store = ReturnType<typeof t.open>;

/** Job B of the GitHub issue, finished; `pr`: its pull request, kept by its report. */
function intoJob(store: Store, pr?: string): string {
  const b = store.jobs.create(spec, 50, github);
  store.events.append({ type: 'job.queued', jobId: b.id, data: { spec, priority: 50 } });
  store.events.append({ type: 'job.started', jobId: b.id, data: {} });
  store.jobs.update(b.id, { status: 'finished', ...(pr ? { sourceState: { source: { pullRequest: pr, follow: 'open' } } } : {}) });
  store.events.append({ type: 'job.finished', jobId: b.id, data: { result: 'pull request ready for review' } });
  return b.id;
}

/** The Signal's job, joined into `into` in the room, and its join ended finished. */
function joinedJob(store: Store, into: string): string {
  const a = store.jobs.create(spec, 50, signal);
  store.events.append({ type: 'job.queued', jobId: a.id, data: { spec, priority: 50 } });
  store.events.append({ type: 'job.room_joined', jobId: a.id, data: { by: 'admin', into } });
  return a.id;
}

function endJoin(store: Store, a: string, into: string): void {
  store.jobs.update(a, { status: 'finished' });
  store.events.append({ type: 'job.room_join_ended', jobId: a, data: { into, status: 'finished', outcome: 'finished' } });
  store.events.append({ type: 'job.finished', jobId: a, data: { result: `done with job ${into}, which it was joined into` } });
}

describe('a joined item in the ledger (issue #3164 part 13)', () => {
  it('follows the item it joined to the pull request and the merge, and a rebuild replays the same rows', () => {
    const store = t.open(t.url());
    const b = intoJob(store, PR);
    const a = joinedJob(store, b);
    expect(store.workItems.get(J)).toMatchObject({ state: 'queued', waitingOn: `the work of job ${b}, which it was joined into` });

    endJoin(store, a, b);
    expect(store.workItems.get(J)).toMatchObject({ state: 'pr_open', pullRequest: PR, pullRequestState: 'open', follows: K });
    expect(store.workItems.get(J)?.blockedCause).toBeUndefined();

    const live = store.workItems.list();
    expect(store.workItems.rebuild()).toBe(2);
    expect(store.workItems.list()).toEqual(live);

    store.events.append({ type: 'job.pull_request_merged', jobId: b, data: { pullRequest: PR, part: false } });
    expect(store.workItems.get(K)?.state).toBe('done');
    expect(store.workItems.get(J)).toMatchObject({ state: 'done', pullRequestState: 'merged', follows: K });
    expect(store.workItems.counts()).toMatchObject({ done: 2, blocked: 0 });
    store.close();
  });

  it('waits on the work it joined while that item is blocked, and moves with it to PR open', () => {
    const store = t.open(t.url());
    const b = intoJob(store);
    expect(store.workItems.get(K)).toMatchObject({ state: 'blocked', blockedCause: 'no_pr' });
    const a = joinedJob(store, b);
    endJoin(store, a, b);
    expect(store.workItems.get(J)).toMatchObject({ state: 'waiting_outside', waitingOn: FOLLOW_WAIT, follows: K });

    store.events.append({ type: 'job.pull_request_seen', jobId: b, data: { pullRequest: PR, wait: 'merge' } });
    expect(store.workItems.get(K)?.state).toBe('pr_open');
    expect(store.workItems.get(J)).toMatchObject({ state: 'pr_open', pullRequest: PR, waitingOn: 'the merge' });

    // A new job of the joined item ends the follow: the item it joined moves on alone.
    store.events.append({ type: 'job.queued', jobId: store.jobs.create(spec, 50, signal).id, data: { spec, priority: 50 } });
    store.events.append({ type: 'job.pull_request_merged', jobId: b, data: { pullRequest: PR, part: false } });
    expect(store.workItems.get(J)?.state).toBe('queued');
    expect(store.workItems.get(J)?.follows).toBeUndefined();
    store.close();
  });
});
