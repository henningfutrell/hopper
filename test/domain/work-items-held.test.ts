// A held job's item is queued (issue #3417): a Decision holds a job that is not at work, and the ledger-vs-jobs check
// expects its item in the queue. An item that waited on a person or on something outside, whose job is then held, goes
// back to queued with the hold reason, so a rebuild of the ledger clears the drift too.
import { describe, expect, it } from 'vitest';
import { ledgerJobsDrift } from '../../src/domain/drift-jobs.ts';
import { transitionOwner } from '../../src/domain/item-lifecycle.ts';
import { applyEvent, LEDGER_EVENT_TYPES, type LedgerJob, type WorkItem } from '../../src/domain/work-items.ts';
import type { EventType, Job } from '../../src/domain/types.ts';

const KEY = 'https://github.com/o/r/issues/1';
const j1: LedgerJob = { id: 'j1', key: KEY, kind: 'github' };

let minute = 0;
const ev = (type: EventType, data: Record<string, unknown> = {}) => ({ type, at: `2026-10-21T11:${String(minute++).padStart(2, '0')}:00.000Z`, data });

function fold(steps: [EventType, Record<string, unknown>?][], from?: WorkItem, job: LedgerJob = j1): WorkItem | undefined {
  let item = from;
  for (const [type, data] of steps) item = applyEvent(item, ev(type, data), KEY, job) ?? item;
  return item;
}

describe('a held job (issue #3417)', () => {
  it('the ledger reads job.held, and the hold is the scheduler\'s', () => {
    expect(LEDGER_EVENT_TYPES.has('job.held')).toBe(true);
    expect(transitionOwner('job.held', { reason: 'r' })).toBe('scheduler');
  });

  it('an item at a person, outside or queued goes to queued with the hold reason', () => {
    const asked = fold([['job.queued'], ['job.started'], ['question.escalated_to_human']]);
    expect(fold([['job.held', { reason: 'the budget is spent' }]], asked)).toMatchObject({ state: 'queued', waitingOn: 'the budget is spent' });
    const parked = fold([['job.queued'], ['job.started'], ['job.parked', { from: 'running', by: 'someone', via: 'ui' }]]);
    expect(fold([['job.held', { reason: 'awaiting acceptance' }]], parked)).toMatchObject({ state: 'queued', waitingOn: 'awaiting acceptance' });
    const outside = fold([['job.queued'], ['job.started'], ['job.waiting', { for: 'a deploy' }]]);
    expect(fold([['job.held', { reason: 'no sandbox' }]], outside)).toMatchObject({ state: 'queued', waitingOn: 'no sandbox' });
    expect(fold([['job.queued'], ['job.held', { reason: 'origin pending' }]])).toMatchObject({ state: 'queued', waitingOn: 'origin pending' });
  });

  it('a join in the waiting room keeps what it waits on', () => {
    const joined = fold([['job.queued'], ['job.room_joined', { into: 'j9' }]]);
    expect(fold([['job.held', { reason: 'awaiting acceptance' }]], joined)).toMatchObject({ state: 'queued', waitingOn: joined?.waitingOn });
  });

  it('an older job\'s hold moves nothing', () => {
    const asked = fold([['job.queued'], ['job.started'], ['question.escalated_to_human']]);
    expect(applyEvent(asked, ev('job.held', { reason: 'r' }), KEY, { id: 'j0', key: KEY, kind: 'github' })).toBeUndefined();
  });

  it('after the hold, the item agrees with its held job', () => {
    const asked = fold([['job.queued'], ['job.started'], ['question.escalated_to_human']]);
    const held = fold([['job.held', { reason: 'the budget is spent' }]], asked)!;
    const job = { id: 'j1', status: 'held', spec: { prompt: 'p' }, priority: 50, approved: false, createdAt: held.eventAt, updatedAt: held.eventAt } as unknown as Job;
    expect(ledgerJobsDrift([{ item: held, job }], '2026-12-01T00:00:00.000Z', 60_000)).toEqual([]);
  });
});
