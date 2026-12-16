// A late event of an ended job (issue #3441): a step of a job's run that changes no job status — a reattach after its
// machine came back, a poll seen, an escalation to a person — can be recorded after the job ended (its run waited on
// its machine while a person cancelled it, or another path failed it). Such an event moved the item back to working or
// to a person while its job was over: the ledger-vs-jobs watcher found it active with its job ended, until the item
// reconciler folded it again. Now it moves nothing, and an event that makes the job live again still moves it.
import { describe, expect, it } from 'vitest';
import { ledgerJobsDrift } from '../../src/domain/drift-jobs.ts';
import { applyEvent, type LedgerJob, type WorkItem } from '../../src/domain/work-items.ts';
import type { EventType, Job, JobStatus } from '../../src/domain/types.ts';

const KEY = 'https://github.com/o/r/issues/1';
const j1: LedgerJob = { id: 'j1', key: KEY, kind: 'github' };

let minute = 0;
const ev = (type: EventType, data: Record<string, unknown> = {}) => ({ type, at: `2026-12-16T10:${String(minute++).padStart(2, '0')}:00.000Z`, data });

function fold(steps: [EventType, Record<string, unknown>?][], from?: WorkItem): WorkItem | undefined {
  let item = from;
  for (const [type, data] of steps) item = applyEvent(item, ev(type, data), KEY, j1) ?? item;
  return item;
}
const ended = (status: JobStatus, at: string): Job => ({ id: 'j1', status, spec: { prompt: 'p' }, priority: 50, approved: false, createdAt: at, updatedAt: at, finishedAt: at } as unknown as Job);

const LATE: [EventType, Record<string, unknown>][] = [
  ['job.reattached', { reason: 'link restored' }],
  ['job.wait_polled', { on: { kind: 'pr', number: 1, event: 'merge' } }],
  ['question.escalated_to_human', { questionId: 'q1' }],
  ['proposal.escalated_to_human', { proposalId: 'p1' }],
  ['research.escalated_to_human', { researchId: 'r1' }],
];

describe('a late event of an ended job (issue #3441)', () => {
  it.each(LATE)('%s after the job ended moves nothing', (type, data) => {
    for (const end of [['job.cancelled', {}], ['job.failed', { error: 'e' }], ['job.finished', { result: 'issue closed as complete' }]] as const) {
      const over = fold([['job.queued'], ['job.started'], [end[0], end[1]]])!;
      expect(applyEvent(over, ev(type, data), KEY, j1)).toBeUndefined();
    }
  });

  it('the item agrees with its ended job after the late event', () => {
    const over = fold([['job.queued'], ['job.started'], ['job.cancelled'], ['job.reattached', { reason: 'link restored' }]])!;
    expect(over.state).toBe('dropped');
    expect(ledgerJobsDrift([{ item: over, job: ended('cancelled', over.eventAt) }], '2026-12-17T00:00:00.000Z', 60_000)).toEqual([]);
  });

  it('a joined item that follows another item is not moved by a late event either', () => {
    const follower = fold([['job.queued'], ['job.room_join_ended', { into: 'j9', status: 'finished', outcome: 'finished', intoKey: 'https://github.com/o/r/issues/9' }], ['job.finished', { result: 'done with job j9' }]])!;
    expect(follower).toMatchObject({ state: 'waiting_outside', follows: 'https://github.com/o/r/issues/9' });
    expect(applyEvent(follower, ev('job.reattached', { reason: 'link restored' }), KEY, j1)).toBeUndefined();
  });

  it('the same events still move the item while its job is at work', () => {
    expect(fold([['job.queued'], ['job.started'], ['question.escalated_to_human', { questionId: 'q1' }]])).toMatchObject({ state: 'needs_you' });
    expect(fold([['job.queued'], ['job.started'], ['job.waiting', { for: 'x' }], ['job.reattached', { reason: 'r' }]])).toMatchObject({ state: 'working' });
  });

  it('an event that makes the ended job live again still moves its item', () => {
    const failed = fold([['job.queued'], ['job.started'], ['job.failed', { error: 'e' }]])!;
    expect(fold([['job.continued']], failed)).toMatchObject({ state: 'working' });
    expect(fold([['handoff.opened']], failed)).toMatchObject({ state: 'needs_you' });
  });
});
