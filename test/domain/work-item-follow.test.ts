// A joined job's item in the item saga (issue #3164 part 13, design.md "Signals: a joined job's item"): the item of a job
// joined into another job follows the item of that job once the join ends finished. It takes that item's pull request and
// state; it is never blocked for want of a pull request of its own, and the item reconciler leaves it to the item it follows.
//
// Feature: a joined item follows the item it joined
//   Scenario: a join in the room says so
//     Given a job in the room, its item queued
//     When it joins job B, then is unjoined
//     Then its item waits on that work, then on nothing
//   Scenario: the join ends finished
//     Given the item of job B in PR open on its pull request
//     When the joined job's join ends finished and its job finishes
//     Then its item follows B's item: in PR open on B's pull request, not blocked
//     And when B's item is done, it is done
//   Scenario: the item it follows is not at a pull request
//     Given B's item blocked or at work
//     Then the joined item waits on the work it was joined into
//   Scenario: the reconciler and a new job
//     Then the item reconciler corrects no follower, and a new job of the item ends the follow
import { describe, expect, it } from 'vitest';
import { correctionOf } from '../../src/domain/item-lifecycle.ts';
import { applyEvent, FOLLOW_WAIT, joinWait, type LedgerJob, type WorkItem } from '../../src/domain/work-items.ts';
import { followItem } from '../../src/domain/work-item-follow.ts';

const J = 'signed-webhook:alerts:a-1';
const K = 'https://github.com/o/r/issues/7';
const PR = 'https://github.com/o/r/pull/9';
const T0 = '2026-12-04T10:00:00.000Z';
const at = (minutes: number) => new Date(Date.parse(T0) + minutes * 60_000).toISOString();
const job: LedgerJob = { id: 'j1', key: J, kind: 'signed-webhook' };

const fold = (events: { type: string; data?: Record<string, unknown>; at?: string }[], start?: WorkItem): WorkItem => {
  let item = start;
  for (const e of events) item = applyEvent(item, { type: e.type as never, at: e.at ?? T0, data: e.data ?? {} }, J, job) ?? item;
  return item!;
};

const inRoom = () => fold([{ type: 'job.queued' }]);
const joined = () => fold([{ type: 'job.room_joined', data: { into: 'k1', by: 'admin' } }], inRoom());
const following = () => fold([
  { type: 'job.room_join_ended', data: { into: 'k1', intoKey: K, status: 'finished', outcome: 'finished' } },
  { type: 'job.finished', data: { result: 'done with job k1, which it was joined into' } },
], joined());

const item = (key: string, o: Partial<WorkItem>): WorkItem => ({
  key, state: 'pr_open', stateSince: T0, eventState: o.state ?? 'pr_open', eventAt: T0, keptWork: [], version: 4, ...o,
});

describe('a joined job\'s item (issue #3164 part 13)', () => {
  it('waits on the work it joined while it is joined in the room, and on nothing once unjoined', () => {
    expect(joined()).toMatchObject({ state: 'queued', waitingOn: joinWait('k1') });
    const unjoined = fold([{ type: 'job.room_unjoined', data: { into: 'k1', by: 'admin' } }], joined());
    expect(unjoined.state).toBe('queued');
    expect(unjoined.waitingOn).toBeUndefined();
    const ended = fold([{ type: 'job.room_join_ended', data: { into: 'k1', status: 'failed', outcome: 'unjoined' } }], joined());
    expect(ended.waitingOn).toBeUndefined();
    expect(ended.follows).toBeUndefined();
  });

  it('follows the item it joined once its join ends finished: never blocked for want of a pull request', () => {
    const f = following();
    expect(f).toMatchObject({ state: 'waiting_outside', follows: K, waitingOn: FOLLOW_WAIT });
    expect(f.blockedCause).toBeUndefined();

    const prOpen = followItem(f, item(K, { pullRequest: PR, pullRequestState: 'open', pullRequestWait: 'checks_running', waitingOn: 'its checks to pass' }), at(1))!;
    expect(prOpen).toMatchObject({ state: 'pr_open', pullRequest: PR, pullRequestState: 'open', pullRequestWait: 'checks_running', waitingOn: 'its checks to pass', follows: K, eventAt: at(1) });
    // Nothing new: no change.
    expect(followItem(prOpen, item(K, { pullRequest: PR, pullRequestState: 'open', pullRequestWait: 'checks_running', waitingOn: 'its checks to pass' }), at(2))).toBeUndefined();

    const done = followItem(prOpen, item(K, { state: 'done', eventState: 'done', pullRequest: PR, pullRequestState: 'merged', wholeMerged: true }), at(3))!;
    expect(done).toMatchObject({ state: 'done', pullRequest: PR, pullRequestState: 'merged', follows: K });
    expect(done.waitingOn).toBeUndefined();
  });

  it('waits on the work it joined while that item is at work, blocked or failed', () => {
    for (const state of ['working', 'blocked', 'failed', 'needs_you'] as const) {
      const next = followItem(item(J, { state: 'pr_open', pullRequest: PR, pullRequestState: 'open', follows: K }), item(K, { state, eventState: state, blockedCause: state === 'blocked' ? 'stale' : undefined }), at(1))!;
      expect(next).toMatchObject({ state: 'waiting_outside', waitingOn: FOLLOW_WAIT });
      expect(next.pullRequest).toBeUndefined();
      expect(next.blockedCause).toBeUndefined();
    }
  });

  it('follows only the item it names', () => {
    expect(followItem(following(), item('https://github.com/o/r/issues/8', { pullRequest: PR, pullRequestState: 'open' }), at(1))).toBeUndefined();
  });

  it('is left to the item it follows by the item reconciler', () => {
    const f = following();
    expect(correctionOf(f, { id: 'j1', status: 'finished', ended: true }, false, at(120))).toBeUndefined();
    const prOpen = followItem(f, item(K, { pullRequest: PR, pullRequestState: 'open' }), at(1))!;
    expect(correctionOf(prOpen, { id: 'j1', status: 'finished', ended: true }, false, at(240))).toBeUndefined();
  });

  it('ends its follow at a new job of the item', () => {
    const next = applyEvent(following(), { type: 'job.queued', at: at(5), data: {} }, J, { ...job, id: 'j2' })!;
    expect(next.state).toBe('queued');
    expect(next.follows).toBeUndefined();
    expect(followItem(next, item(K, { pullRequest: PR, pullRequestState: 'open' }), at(6))).toBeUndefined();
  });
});
