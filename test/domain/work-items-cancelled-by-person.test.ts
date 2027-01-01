// A person's cancel of a job (issue #3585): its item is dropped, and the ledger keeps that a person's cancel dropped it while
// it stays dropped, so Intake does not take it again. A cancel by the hopper or the source keeps no such mark. Any move —
// a person's Run again makes a new job — forgets it.
import { describe, expect, it } from 'vitest';
import { applyEvent, type LedgerJob, type WorkItem } from '../../src/domain/work-items.ts';
import { PERSON_CANCEL_REASON } from '../../src/domain/item-lifecycle.ts';
import type { EventType } from '../../src/domain/types.ts';

const KEY = 'https://github.com/o/r/issues/1';
const j1: LedgerJob = { id: 'j1', key: KEY, kind: 'github' };
const j2: LedgerJob = { id: 'j2', key: KEY, kind: 'github' };

let minute = 0;
const ev = (type: EventType, data: Record<string, unknown> = {}) => ({ type, at: `2026-12-30T12:${String(minute++).padStart(2, '0')}:00.000Z`, data });

function fold(steps: [EventType, Record<string, unknown>?, LedgerJob?][], from?: WorkItem): WorkItem | undefined {
  let item = from;
  for (const [type, data, job] of steps) item = applyEvent(item, ev(type, data), KEY, job ?? j1) ?? item;
  return item;
}

describe('a person\'s cancel of a job (issue #3585)', () => {
  it('drops the item, and the ledger keeps that a person cancelled it', () => {
    expect(fold([['job.queued'], ['job.started'], ['job.cancelled', { reason: PERSON_CANCEL_REASON }]])).toMatchObject({ state: 'dropped', cancelledByPerson: true });
  });

  it('a cancel by the hopper or the source keeps no such mark', () => {
    for (const reason of ['issue closed', 'label removed', 'unassigned']) {
      expect(fold([['job.queued'], ['job.started'], ['job.cancelled', { reason }]])!.cancelledByPerson).toBeUndefined();
    }
  });

  it('a new job of its item forgets it', () => {
    const cancelled = fold([['job.queued'], ['job.started'], ['job.cancelled', { reason: PERSON_CANCEL_REASON }]])!;
    const queued = fold([['job.queued', {}, j2]], cancelled)!;
    expect(queued.state).toBe('queued');
    expect(queued.cancelledByPerson).toBeUndefined();
  });
});
