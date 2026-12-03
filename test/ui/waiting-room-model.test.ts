// Issue #3025 part 2: the waiting room view's pure parts — the filters, the room order as a person moves rows, the dependent
// chains among the room's jobs, and the settings form.
import { describe, expect, it } from 'vitest';
import type { RoomEntry } from '../../src/domain/waiting-room.ts';
import { NO_FILTER, chainsOf, draftOf, filterRoom, movedInRoom, optionsOf, settingsOf } from '../../ui/src/model/waiting-room.ts';

const entry = (n: number, o: Partial<RoomEntry> = {}): RoomEntry => ({
  jobId: `j${n}`, repo: 'octo/app', number: n, source: 'github', priority: 50, queuedAt: `2026-12-02T10:0${n}:00.000Z`,
  kind: 'default', reason: 'waiting room: the default is to wait', ready: true, on: [], dependsOn: [], ...o,
});
const dep = (n: number, state: 'open' | 'ended' | 'not_found' = 'open', repo = 'octo/app') => ({ repo, number: n, url: `https://github.com/${repo}/issues/${n}`, state });

describe('the waiting room view (issue #3025, part 2)', () => {
  it('filters by source, repository, reason, ready or blocked, and high priority', () => {
    const jobs = [
      entry(1), entry(2, { repo: 'octo/web', source: 'other' }), entry(3, { kind: 'blocked', ready: false, on: ['octo/app#1'] }),
      entry(4, { kind: 'wait-tag', priority: 80 }),
    ];
    const ids = (f: Partial<typeof NO_FILTER>) => filterRoom(jobs, { ...NO_FILTER, ...f }, 70).map((j) => j.jobId);
    expect(ids({})).toEqual(['j1', 'j2', 'j3', 'j4']);
    expect(ids({ source: 'other' })).toEqual(['j2']);
    expect(ids({ repo: 'octo/app' })).toEqual(['j1', 'j3', 'j4']);
    expect(ids({ kind: 'wait-tag' })).toEqual(['j4']);
    expect(ids({ state: 'ready' })).toEqual(['j1', 'j2', 'j4']);
    expect(ids({ state: 'blocked' })).toEqual(['j3']);
    expect(ids({ high: true })).toEqual(['j4']);
    expect(optionsOf(jobs, 'repo')).toEqual(['octo/app', 'octo/web']);
  });

  it('moves a row up, down or to the top of the room order', () => {
    const ids = ['a', 'b', 'c', 'd'];
    expect(movedInRoom(ids, 'c', 'up')).toEqual(['a', 'c', 'b', 'd']);
    expect(movedInRoom(ids, 'a', 'up')).toEqual(ids);
    expect(movedInRoom(ids, 'b', 'down')).toEqual(['a', 'c', 'b', 'd']);
    expect(movedInRoom(ids, 'd', 'down')).toEqual(ids);
    expect(movedInRoom(ids, 'd', 'top')).toEqual(['d', 'a', 'b', 'c']);
  });

  it('groups a dependent chain: each job right after the job of the room it waits on, one step deeper', () => {
    const jobs = [
      entry(3, { dependsOn: [dep(2)] }), entry(9), entry(2, { dependsOn: [dep(1)] }), entry(1),
      entry(4, { dependsOn: [dep(1), dep(77, 'open', 'octo/other')] }), entry(5, { dependsOn: [dep(1, 'ended')] }),
    ];
    expect(chainsOf(jobs).map((r) => [r.job.jobId, r.depth, r.after])).toEqual([
      ['j9', 0, []], ['j1', 0, []], ['j2', 1, ['octo/app#1']], ['j3', 2, ['octo/app#2']], ['j4', 1, ['octo/app#1']], ['j5', 0, []],
    ]);
  });

  it('shows each job of a cycle once', () => {
    const jobs = [entry(1, { dependsOn: [dep(2)] }), entry(2, { dependsOn: [dep(1)] })];
    expect(chainsOf(jobs).map((r) => [r.job.jobId, r.depth])).toEqual([['j1', 0], ['j2', 1]]);
  });

  it('reads the settings form: label lists apart by commas; an override sets only what it names', () => {
    const settings = { disposition: 'wait' as const, waitLabels: ['hopper:wait', 'wait'], hotLabels: ['hopper:hot'], dependencyHolds: true, overrides: [{ scope: 'repo' as const, name: 'octo/app', disposition: 'auto-launch' as const }], order: 'priority' as const, priorityLevels: [{ name: 'high', min: 75 }, { name: 'low', min: 0 }] };
    const draft = draftOf(settings);
    expect(draft.waitLabels).toBe('hopper:wait, wait');
    expect(settingsOf(draft)).toEqual({ ok: true, settings });
    expect(settingsOf({ ...draft, hotLabels: ' hot , ,urgent ' })).toMatchObject({ ok: true, settings: { hotLabels: ['hot', 'urgent'] } });
    const two = { ...draft, overrides: [...draft.overrides, { ...draft.overrides[0]!, name: 'Octo/App' }] };
    expect(settingsOf(two)).toEqual({ ok: false, error: 'Two overrides for the repo Octo/App.' });
    expect(settingsOf({ ...draft, overrides: [{ scope: 'repo', name: 'app', disposition: '', waitLabels: '', hotLabels: '' }] })).toMatchObject({ ok: false });
    expect(settingsOf({ ...draft, overrides: [{ scope: 'org', name: ' ', disposition: '', waitLabels: '', hotLabels: '' }] })).toMatchObject({ ok: false });
  });
});

describe('priority levels in the waiting room view (issue #3025, part 4)', () => {
  it('filters by priority level, and lists the levels the jobs have', () => {
    const jobs = [entry(1, { level: 'high' }), entry(2, { level: 'low' }), entry(3)];
    expect(filterRoom(jobs, { ...NO_FILTER, level: 'high' }, null).map((j) => j.jobId)).toEqual(['j1']);
    expect(optionsOf(jobs, 'level')).toEqual(['high', 'low']);
  });

  it('reads the priority levels as a person types them: a name and its lowest priority, apart by commas', () => {
    const draft = draftOf({ disposition: 'wait', waitLabels: [], hotLabels: [], dependencyHolds: true, overrides: [], order: 'oldest', priorityLevels: [{ name: 'high', min: 75 }, { name: 'low', min: 0 }] });
    expect(draft.priorityLevels).toBe('high 75, low 0');
    expect(settingsOf({ ...draft, priorityLevels: ' urgent 90 , , later 0' })).toMatchObject({ ok: true, settings: { order: 'oldest', priorityLevels: [{ name: 'urgent', min: 90 }, { name: 'later', min: 0 }] } });
    expect(settingsOf({ ...draft, priorityLevels: 'urgent' })).toEqual({ ok: false, error: 'Each priority level is a name and its lowest priority, a whole number from 0 to 100: urgent.' });
    expect(settingsOf({ ...draft, priorityLevels: 'a 1, A 2' })).toEqual({ ok: false, error: 'Two priority levels are named a.' });
  });
});
