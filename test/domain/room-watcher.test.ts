// Issue #3026: the waiting room watcher's pure parts — the level that applies to a job, the sources it gardens, quiet hours,
// how an act is judged against the level and the room, and what is wrong with an act or a setting.
import { describe, expect, it } from 'vitest';
import { DEFAULT_ROOM_WATCHER, gardens, inQuietHours, judgeAct, leastLevel, roomWatcherProblem, watcherActProblem, watcherLevelOf, type RoomWatcherSettings } from '../../src/domain/room-watcher.ts';
import { DEFAULT_WAITING_ROOM, roomHoldOf } from '../../src/domain/waiting-room.ts';

const s = (o: Partial<RoomWatcherSettings> = {}): RoomWatcherSettings => ({ ...DEFAULT_ROOM_WATCHER, ...o });
const src = (repo: string, source = 'github') => ({ repo, source });

describe('the watcher level of a job', () => {
  it('is the setting, then the organisation, the repository and the source override, case blind', () => {
    const w = s({ level: 'advisory', overrides: [{ scope: 'org', name: 'Octo', level: 'auto-promote' }, { scope: 'repo', name: 'octo/app', level: 'auto-reorder' }, { scope: 'source', name: 'quiet', level: 'off' }] });
    // Issue #3328: the watcher releases ready jobs itself unless a person set it lower.
    expect(DEFAULT_ROOM_WATCHER.level).toBe('auto-promote');
    expect(watcherLevelOf(w, src('other/x'))).toBe('advisory');
    expect(watcherLevelOf(w, src('octo/lib'))).toBe('auto-promote');
    expect(watcherLevelOf(w, src('octo/app'))).toBe('auto-reorder');
    expect(watcherLevelOf(w, src('octo/app', 'quiet'))).toBe('off');
  });

  it('gardens only the sources named, and nothing at off', () => {
    expect(gardens(s(), src('a/b'))).toBe(true);
    expect(gardens(s({ sources: ['GitHub'] }), src('a/b'))).toBe(true);
    expect(gardens(s({ sources: ['gitlab'] }), src('a/b'))).toBe(false);
    expect(gardens(s({ level: 'off' }), src('a/b'))).toBe(false);
  });

  it('a room-wide act takes the least level of its jobs', () => {
    expect(leastLevel(['auto-reorder', 'advisory', 'auto-promote'])).toBe('advisory');
    expect(leastLevel(['auto-reorder'])).toBe('auto-reorder');
  });
});

describe('quiet hours', () => {
  it('hold within a day and past midnight, in UTC', () => {
    const at = (h: number, m = 0) => new Date(Date.UTC(2026, 11, 2, h, m));
    expect(inQuietHours(undefined, at(3))).toBe(false);
    expect(inQuietHours({ from: '09:00', to: '17:00' }, at(9))).toBe(true);
    expect(inQuietHours({ from: '09:00', to: '17:00' }, at(17))).toBe(false);
    expect(inQuietHours({ from: '22:00', to: '06:30' }, at(23))).toBe(true);
    expect(inQuietHours({ from: '22:00', to: '06:30' }, at(6, 29))).toBe(true);
    expect(inQuietHours({ from: '22:00', to: '06:30' }, at(12))).toBe(false);
  });
});

describe('judging an act', () => {
  const ready = { kind: 'default' as const, reason: 'waiting room: the default is to wait' };
  it('advisory suggests every act; auto-promote applies promotions, flags and holds; auto-reorder applies every act', () => {
    for (const kind of ['promote', 'reorder', 'link', 'flag', 'hold'] as const) expect(judgeAct(kind, 'advisory', { hold: ready, quiet: false })).toEqual({ outcome: 'suggested', why: 'advisory only suggests it' });
    expect(judgeAct('promote', 'auto-promote', { hold: ready, quiet: false }).outcome).toBe('applied');
    expect(judgeAct('flag', 'auto-promote', { hold: ready, quiet: false }).outcome).toBe('applied');
    expect(judgeAct('reorder', 'auto-promote', { quiet: false }).outcome).toBe('suggested');
    expect(judgeAct('link', 'auto-reorder', { hold: ready, quiet: false }).outcome).toBe('applied');
    expect(judgeAct('reorder', 'auto-reorder', { quiet: false }).outcome).toBe('applied');
  });

  it('applies a join only at auto-reorder, whatever holds the job (issue #3164 part 2)', () => {
    expect(judgeAct('join', 'auto-promote', { hold: ready, quiet: true })).toEqual({ outcome: 'suggested', why: 'auto-promote only suggests it' });
    expect(judgeAct('join', 'auto-reorder', { hold: { kind: 'wait-tag', reason: 'x' }, quiet: true }).outcome).toBe('applied');
  });

  it('never promotes a job something but the default disposition holds, at any level; the wait tag wins', () => {
    for (const level of ['advisory', 'auto-promote', 'auto-reorder'] as const) {
      expect(judgeAct('promote', level, { hold: { kind: 'wait-tag', reason: 'waiting room: tagged hopper:wait' }, quiet: false })).toEqual({ outcome: 'skipped', why: 'the watcher never promotes it: waiting room: tagged hopper:wait' });
      expect(judgeAct('promote', level, { hold: { kind: 'flagged', reason: 'x' }, quiet: false }).outcome).toBe('skipped');
      expect(judgeAct('promote', level, { hold: { kind: 'blocked', reason: 'x' }, quiet: false }).outcome).toBe('skipped');
      expect(judgeAct('promote', level, { hold: { kind: 'held', reason: 'x' }, quiet: false }).outcome).toBe('skipped');
      expect(judgeAct('promote', level, { hold: 'review', quiet: false }).why).toBe('the queue gate holds it for a person to review');
    }
  });

  it('suggests a promotion in quiet hours, skips at off, and keeps a skip as skipped', () => {
    expect(judgeAct('promote', 'auto-reorder', { hold: ready, quiet: true })).toEqual({ outcome: 'suggested', why: 'quiet hours: the watcher promotes nothing now' });
    expect(judgeAct('link', 'auto-reorder', { hold: ready, quiet: true }).outcome).toBe('applied');
    expect(judgeAct('promote', 'off', { hold: ready, quiet: false }).outcome).toBe('skipped');
    expect(judgeAct('skip', 'auto-reorder', { hold: ready, quiet: false }).outcome).toBe('skipped');
  });
});

describe('what is wrong', () => {
  it('with an act', () => {
    expect(watcherActProblem({ kind: 'promote', reason: 'ready', jobId: 'j1' })).toBeUndefined();
    expect(watcherActProblem({ kind: 'promote', reason: ' ' , jobId: 'j1' })).toBe('an act has a reason');
    expect(watcherActProblem({ kind: 'flag', reason: 'thin' })).toBe('a flag names its job in jobId');
    expect(watcherActProblem({ kind: 'reorder', reason: 'chain' })).toBe('a reorder names its jobs in jobIds');
    expect(watcherActProblem({ kind: 'link', reason: 'r', jobId: 'j1', dependency: '#3' })).toBe('a link names its dependency as owner/name#N');
    expect(watcherActProblem({ kind: 'link', reason: 'r', jobId: 'j1', dependency: 'octo/app#3' })).toBeUndefined();
    expect(watcherActProblem({ kind: 'join', reason: 'r', jobId: 'j1' })).toBe('a join names the job it joins in into');
    expect(watcherActProblem({ kind: 'join', reason: 'r', jobId: 'j1', into: 'j1' })).toBe('a job does not join itself');
    expect(watcherActProblem({ kind: 'join', reason: 'r', jobId: 'j1', into: 'j2' })).toBeUndefined();
  });

  it('with a setting', () => {
    expect(roomWatcherProblem(s())).toBeUndefined();
    expect(roomWatcherProblem(s({ sweepMinutes: 0 }))).toBe('the sweep is a whole number of minutes from 1 to 1440');
    expect(roomWatcherProblem(s({ quietHours: { from: '9:00', to: '17:00' } }))).toBe('quiet hours are HH:MM to HH:MM');
    expect(roomWatcherProblem(s({ quietHours: { from: '09:00', to: '09:00' } }))).toBe('quiet hours start and end at different times');
    expect(roomWatcherProblem(s({ overrides: [{ scope: 'repo', name: 'a/b', level: 'off' }, { scope: 'repo', name: 'A/B', level: 'advisory' }] }))).toBe('repo a/b has two overrides');
  });
});

describe('a job the watcher flagged or held', () => {
  const job = { id: 'j1', source: { kind: 'github', source: 'github', key: 'k', repo: 'octo/app', number: 1, labels: ['hopper'] } } as Parameters<typeof roomHoldOf>[0];
  it('waits flagged or held, after a wait tag', () => {
    expect(roomHoldOf({ ...job, roomFlag: { actId: 'a1', kind: 'flag', reason: 'the spec is thin' } }, DEFAULT_WAITING_ROOM)).toEqual({ kind: 'flagged', reason: 'waiting room: flagged for a person by the watcher: the spec is thin' });
    expect(roomHoldOf({ ...job, roomFlag: { actId: 'a1', kind: 'hold', reason: 'it overlaps a running job' } }, DEFAULT_WAITING_ROOM)?.kind).toBe('held');
    expect(roomHoldOf({ ...job, source: { ...job.source!, labels: ['hopper:wait'] }, roomFlag: { actId: 'a1', kind: 'flag', reason: 'x' } }, DEFAULT_WAITING_ROOM)?.kind).toBe('wait-tag');
  });

  it('waits held when the watcher joined it into another job (issue #3164 part 2)', () => {
    expect(roomHoldOf({ ...job, roomFlag: { actId: 'a1', kind: 'join', into: 'j9', reason: 'the same incident' } }, DEFAULT_WAITING_ROOM)).toEqual({ kind: 'held', reason: 'waiting room: joined into job j9 by the watcher: the same incident' });
  });

  it('waits held when a person joined it into another job, with or without a reason (issue #3164 part 5)', () => {
    expect(roomHoldOf({ ...job, roomFlag: { kind: 'join', into: 'j9', by: 'Pat', reason: 'the same incident' } }, DEFAULT_WAITING_ROOM)).toEqual({ kind: 'held', reason: 'waiting room: joined into job j9 by Pat: the same incident' });
    expect(roomHoldOf({ ...job, roomFlag: { kind: 'join', into: 'j9', by: 'Pat', reason: '' } }, DEFAULT_WAITING_ROOM)).toEqual({ kind: 'held', reason: 'waiting room: joined into job j9 by Pat' });
  });
});
