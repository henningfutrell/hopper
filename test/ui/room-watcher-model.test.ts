// Issue #3026 part 3: the waiting room watcher in the UI, the pure parts — an act and a run in plain words, which answers
// (Confirm, Undo) an act still takes, the acts that name one job, the room log (acts and runs, newest first), and the
// watcher's settings form.
import { describe, expect, it } from 'vitest';
import { DEFAULT_ROOM_WATCHER, type WatcherAct, type WatcherRunView } from '../../src/domain/room-watcher.ts';
import { actAnswers, actText, actsOfJob, paceText, roomLog, runText, skipText, watcherDraftOf, watcherSettingsOf } from '../../ui/src/model/room-watcher.ts';

const act = (id: string, o: Partial<WatcherAct> = {}): WatcherAct => ({
  id, runId: 'run1', at: '2026-12-02T10:00:00.000Z', trigger: 'sweep', level: 'advisory', kind: 'promote', reason: 'ready', jobId: 'j1', outcome: 'suggested', ...o,
});
const run = (jobId: string, o: Partial<WatcherRunView> = {}): WatcherRunView => ({ jobId, startedAt: '2026-12-02T10:00:00.000Z', trigger: 'sweep', room: 3, atWork: 1, ...o });

describe('the waiting room watcher in the UI (issue #3026 part 3)', () => {
  it('says an act in plain words: what the hopper did with it, what it is, and a person\'s answer', () => {
    expect(actText(act('a'))).toBe('suggested: promote onto the queue');
    expect(actText(act('a', { kind: 'link', dependency: 'octo/app#30', outcome: 'applied' }))).toBe('applied: link a dependency on octo/app#30');
    expect(actText(act('a', { kind: 'join', into: 'j9', outcome: 'applied' }))).toBe('applied: join into job j9');
    expect(actText(act('a', { kind: 'flag', outcome: 'skipped', why: 'the watcher is off for it' }))).toBe('skipped: flag for a person (the watcher is off for it)');
    expect(actText(act('a', { settled: { how: 'undone', by: 'alice', at: '2026-12-02T11:00:00.000Z' } }))).toBe('suggested: promote onto the queue · undone by alice');
  });

  it('Confirm and Undo only for an act no person answered; a skipped act takes neither', () => {
    expect(actAnswers(act('a'))).toEqual({ confirm: true, undo: true });
    expect(actAnswers(act('a', { outcome: 'applied' }))).toEqual({ confirm: true, undo: true });
    expect(actAnswers(act('a', { outcome: 'skipped' }))).toEqual({ confirm: false, undo: false });
    expect(actAnswers(act('a', { settled: { how: 'confirmed', by: 'alice', at: '2026-12-02T11:00:00.000Z' } }))).toEqual({ confirm: false, undo: false });
  });

  it('the acts that name a job: its own, and a reorder that lists it', () => {
    const acts = [act('a'), act('b', { jobId: 'j2' }), act('c', { kind: 'reorder', jobId: undefined, jobIds: ['j2', 'j1'] })];
    expect(actsOfJob(acts, 'j1').map((a) => a.id)).toEqual(['a', 'c']);
    expect(actsOfJob(acts, 'j3')).toEqual([]);
  });

  it('says a run in plain words: its trigger, the room it saw, and how it ended', () => {
    expect(runText(run('r1'))).toBe('run on the old timer: 3 in the room, 1 at work · at work now');
    expect(runText(run('r1', { trigger: 'event', event: 'job.queued', ended: { at: '2026-12-02T10:02:00.000Z', outcome: 'recorded', acts: 2, dropped: 1 } })))
      .toBe('run on an event (job.queued): 3 in the room, 1 at work · 2 acts kept, 1 line dropped');
    expect(runText(run('r1', { ended: { at: '2026-12-02T10:02:00.000Z', outcome: 'failed', acts: 0, dropped: 0, error: 'cancelled' } }))).toBe('run on the old timer: 3 in the room, 1 at work · failed: cancelled');
    expect(runText(run('r1', { ended: { at: '2026-12-02T10:02:00.000Z', outcome: 'unread', acts: 0, dropped: 0 } }))).toBe('run on the old timer: 3 in the room, 1 at work · no act read: its answer had no acts block');
    // Issue #3419: the agent's own error shows.
    expect(runText(run('r1', { ended: { at: '2026-12-02T10:02:00.000Z', outcome: 'unread', acts: 0, dropped: 0, error: 'its agent is not logged in' } }))).toBe('run on the old timer: 3 in the room, 1 at work · no act read: its agent is not logged in');
    expect(runText(run('r1', { trigger: 'change', changed: ['entered the room: octo/app#3', 'the watcher setting changed'] })))
      .toBe('run on a change: 3 in the room, 1 at work · changed: entered the room: octo/app#3; the watcher setting changed · at work now');
  });

  it('counts the runs the watcher skipped (issue #3374), and says nothing with none in the last day', () => {
    expect(skipText({ sinceLastRun: 1, lastDay: 12 })).toBe('1 run skipped since the last run, 12 runs in the last 24 hours: nothing the watcher reads changed.');
    expect(skipText({ sinceLastRun: 0, lastDay: 0 })).toBeUndefined();
    expect(skipText(undefined)).toBeUndefined();
    // Issue #3580: the pace of the last hour.
    expect(paceText({ checks: 12, runs: 1 })).toBe('Last hour: 12 routine checks, 1 agent run.');
    expect(paceText({ checks: 1, runs: 0 })).toBe('Last hour: 1 routine check, 0 agent runs.');
    expect(paceText(undefined)).toBeUndefined();
  });

  it('the room log: acts and runs, newest first, at most the limit', () => {
    const log = roomLog([act('a', { at: '2026-12-02T10:01:00.000Z' }), act('b', { at: '2026-12-02T10:03:00.000Z' })], [run('r1', { startedAt: '2026-12-02T10:02:00.000Z' })], 10);
    expect(log.map((e) => (e.kind === 'act' ? e.act.id : e.run.jobId))).toEqual(['b', 'r1', 'a']);
    expect(roomLog([act('a'), act('b')], [run('r1')], 2)).toHaveLength(2);
  });

  it('the settings form: reads back the setting it was made from, and says what is wrong', () => {
    const s = { level: 'auto-promote' as const, overrides: [{ scope: 'repo' as const, name: 'octo/app', level: 'off' as const }], sources: ['github'], harness: 'claude', model: 'opus', quietHours: { from: '22:00', to: '06:00' } };
    expect(watcherSettingsOf(watcherDraftOf(s))).toEqual({ ok: true, settings: s });
    expect(watcherSettingsOf(watcherDraftOf(DEFAULT_ROOM_WATCHER))).toEqual({ ok: true, settings: DEFAULT_ROOM_WATCHER });
    const d = watcherDraftOf(DEFAULT_ROOM_WATCHER);
    expect(watcherSettingsOf({ ...d, quietFrom: '22:00' })).toEqual({ ok: false, error: 'Quiet hours need a start and an end, as HH:MM.' });
    expect(watcherSettingsOf({ ...d, overrides: [{ scope: 'org', name: ' ', level: 'off' }] })).toMatchObject({ ok: false });
    expect(watcherSettingsOf({ ...d, overrides: [{ scope: 'org', name: 'octo', level: 'off' }, { scope: 'org', name: 'Octo', level: 'advisory' }] })).toMatchObject({ ok: false });
  });
});
