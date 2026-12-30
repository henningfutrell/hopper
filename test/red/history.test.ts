// The red items read from a history (issue #3341, src/red/history.ts): failed question-model calls, waiting room watcher
// runs, landing batches and the self-update. Repeated failures of one part and cause are one item with a count; an item
// clears itself once the part works again; a new cause is an item of its own.
import { describe, expect, it } from 'vitest';
import type { AgentCallRecord } from '../../src/domain/agent-calls.ts';
import type { DomainEvent } from '../../src/domain/types.ts';
import { agentCallItems, landingItems, updateItems, watcherItems } from '../../src/red/history.ts';

const s = { criticalAt: 3 };
let seq = 0;

function call(subsystem: string, outcome: AgentCallRecord['outcome'], endedAt: string, error?: string, jobId?: string): AgentCallRecord {
  return {
    id: `c-${++seq}`, class: 'supporting', caller: { subsystem, actor: { kind: 'hopper' } }, callee: {}, scope: jobId ? { jobId } : {},
    startedAt: endedAt, deadlineAt: endedAt, outcome, endedAt, usageEvents: [], ...(error ? { error } : {}),
  };
}

const event = (type: string, at: string, data: Record<string, unknown>, jobId?: string): DomainEvent =>
  ({ seq: ++seq, type, at, data, ...(jobId ? { jobId } : {}) }) as unknown as DomainEvent;

describe('agent-call items (the question model)', () => {
  it('makes repeated failures of one subsystem and cause one item with a count, critical from criticalAt', () => {
    const failed = [
      call('questions', 'error', '2026-12-09T10:03:00.000Z', 'model refused: 429 rate limited at 10:03', 'j-3'),
      call('questions', 'error', '2026-12-09T10:02:00.000Z', 'model refused: 429 rate limited at 10:02', 'j-2'),
      call('questions', 'error', '2026-12-09T10:01:00.000Z', 'model refused: 429 rate limited at 10:01', 'j-1'),
    ];
    const items = agentCallItems(failed, new Map(), s);
    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({
      source: 'agent-call', subsystem: 'questions', severity: 'critical', count: 3,
      firstSeen: '2026-12-09T10:01:00.000Z', lastSeen: '2026-12-09T10:03:00.000Z',
      related: { jobId: 'j-3', agentCallId: failed[0]!.id }, cause: 'The call failed: model refused: 429 rate limited at 10:03',
      fix: { setting: '#settings/questions' },
    });
    expect(items[0]!.fix.text).toMatch(/question levels/);
    expect(items[0]!.clearedAt).toBeUndefined();
  });

  it('keeps another cause and another subsystem apart', () => {
    const items = agentCallItems([
      call('questions', 'timeout', '2026-12-09T10:02:00.000Z'),
      call('questions', 'error', '2026-12-09T10:01:00.000Z', 'boom'),
      call('plugin:my-check', 'cut_off', '2026-12-09T10:00:00.000Z'),
    ], new Map(), s);
    expect(items.map((i) => [i.subsystem, i.count, i.severity, i.cause])).toEqual([
      ['questions', 1, 'warning', 'The call did not end in time.'],
      ['questions', 1, 'warning', 'The call failed: boom'],
      ['plugin:my-check', 1, 'warning', 'The hopper stopped during the call (a restart), so the call has no answer.'],
    ]);
    expect(items[2]!.fix).toMatchObject({ setting: '#plugins' });
  });

  it('clears the item once a later call of that subsystem is answered, with the same id', () => {
    const failed = [call('questions', 'error', '2026-12-09T10:01:00.000Z', 'boom')];
    const [red] = agentCallItems(failed, new Map(), s);
    const [cleared] = agentCallItems(failed, new Map([['questions', '2026-12-09T10:05:00.000Z']]), s);
    expect(cleared).toMatchObject({ id: red!.id, clearedAt: '2026-12-09T10:05:00.000Z', count: 1 });
    // An answer before the failure clears nothing.
    expect(agentCallItems(failed, new Map([['questions', '2026-12-09T10:00:00.000Z']]), s)[0]!.clearedAt).toBeUndefined();
  });
});

describe('waiting room watcher items', () => {
  it('reads failed and unread runs, newest first, until a run is recorded again', () => {
    const ended = [
      event('waiting_room.watcher_run_ended', '2026-12-09T10:04:00.000Z', { outcome: 'unread', acts: 0, dropped: 0 }, 'j-4'),
      event('waiting_room.watcher_run_ended', '2026-12-09T10:03:00.000Z', { outcome: 'unread', acts: 0, dropped: 0 }, 'j-3'),
      event('waiting_room.watcher_run_ended', '2026-12-09T10:02:00.000Z', { outcome: 'failed', acts: 0, dropped: 0, error: 'failed' }, 'j-2'),
    ];
    const items = watcherItems(ended, s);
    expect(items.map((i) => [i.count, i.related.jobId, i.clearedAt])).toEqual([[2, 'j-4', undefined], [1, 'j-2', undefined]]);
    expect(items[0]!.cause).toMatch(/no acts block/);
    // Issue #3419: the newest unread run's own error is the cause, as an agent that is not logged in.
    const signedOut = event('waiting_room.watcher_run_ended', '2026-12-09T10:06:00.000Z', { outcome: 'unread', acts: 0, dropped: 0, error: 'its agent is not logged in' }, 'j-6');
    expect(watcherItems([signedOut, ...ended], s)[0]).toMatchObject({ count: 3, cause: 'The hopper read no act from the answer of the run: its agent is not logged in.' });
    expect(items[0]!.fix).toMatchObject({ command: 'hopper waiting trail', setting: '#settings/waiting-room' });

    const recorded = [event('waiting_room.watcher_run_ended', '2026-12-09T10:05:00.000Z', { outcome: 'recorded', acts: 1, dropped: 0 }, 'j-5'), ...ended];
    expect(watcherItems(recorded, s).map((i) => i.clearedAt)).toEqual(['2026-12-09T10:05:00.000Z', '2026-12-09T10:05:00.000Z']);
  });
});

describe('landing batch items (CI)', () => {
  it('is red per repository from a failed batch run until a batch is promoted', () => {
    const failed = event('landing_batch.failed', '2026-12-09T10:00:00.000Z', { repo: 'o/r', url: 'https://github.com/o/r/pull/9', reason: 'checks failed: shard (4)', checks: ['shard (4)'] });
    const [item] = landingItems([failed], s);
    expect(item).toMatchObject({ source: 'landing-batch', subsystem: 'o/r', count: 1, cause: 'checks failed: shard (4)', related: { repo: 'o/r', url: 'https://github.com/o/r/pull/9' } });
    expect(item!.clearedAt).toBeUndefined();
    const promoted = event('landing_batch.promoted', '2026-12-09T11:00:00.000Z', { repo: 'o/r' });
    expect(landingItems([promoted, failed], s)[0]).toMatchObject({ id: item!.id, clearedAt: '2026-12-09T11:00:00.000Z' });
    // Another repository's promotion clears nothing.
    expect(landingItems([{ ...promoted, data: { repo: 'o/other' } } as DomainEvent, failed], s)[0]!.clearedAt).toBeUndefined();
  });

  it('makes a failed revert critical at once', () => {
    const [item] = landingItems([event('landing_batch.revert_failed', '2026-12-09T10:00:00.000Z', { repo: 'o/r', reason: 'a direct commit' })], s);
    expect(item).toMatchObject({ severity: 'critical', count: 1, what: expect.stringMatching(/revert/) });
  });

  it('clears a failed revert when a later batch of its repository is promoted (fixed forward)', () => {
    const failed = event('landing_batch.revert_failed', '2026-12-09T10:00:00.000Z', { repo: 'o/r', reason: 'merge conflict' });
    const promoted = event('landing_batch.promoted', '2026-12-09T12:00:00.000Z', { repo: 'o/r' });
    expect(landingItems([promoted, failed], s).find((i) => i.what.includes('revert'))).toMatchObject({ clearedAt: '2026-12-09T12:00:00.000Z' });
    const earlier = { ...promoted, at: '2026-12-09T09:00:00.000Z' } as DomainEvent;
    expect(landingItems([failed, earlier], s).find((i) => i.what.includes('revert'))!.clearedAt).toBeUndefined();
    const other = { ...promoted, data: { repo: 'o/other' } } as DomainEvent;
    expect(landingItems([other, failed], s).find((i) => i.what.includes('revert'))!.clearedAt).toBeUndefined();
  });
});

describe('self-update items', () => {
  it('is red from a failed update until an update is applied', () => {
    const failed = event('update.failed', '2026-12-09T10:00:00.000Z', { to: 'abc', error: 'npm ci failed' });
    expect(updateItems([failed], s)[0]).toMatchObject({ severity: 'critical', cause: 'The update failed: npm ci failed', fix: { setting: '#settings/version' } });
    expect(updateItems([event('update.applied', '2026-12-09T11:00:00.000Z', {}), failed], s)[0]!.clearedAt).toBe('2026-12-09T11:00:00.000Z');
  });
});
