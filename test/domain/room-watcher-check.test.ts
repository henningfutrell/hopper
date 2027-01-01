// Issue #3580: the waiting room watcher's routine check — the clear promotions the hopper makes itself, and the jobs that
// need an agent's judgment — and the quiet hours as part of what the watcher reads.
import { describe, expect, it } from 'vitest';
import { changedInRoom, MAX_JUDGMENTS, ROUTINE_PROMOTE_REASON, routineCheck } from '../../src/domain/room-watcher-check.ts';
import { contextChanges, contextOf, fingerprintOf, sameContext, watcherContext } from '../../src/domain/room-watcher-context.ts';
import { DEFAULT_ROOM_WATCHER } from '../../src/domain/room-watcher.ts';
import type { RoomEntry } from '../../src/domain/waiting-room.ts';

const entry = (jobId: string, o: Partial<RoomEntry> = {}): RoomEntry => ({
  jobId, title: `Job ${jobId}`, repo: 'octo/app', number: Number(jobId.slice(1)), source: 'github', priority: 50, queuedAt: '2026-12-02T10:00:00.000Z',
  kind: 'default', reason: 'waiting room: waits for a person', ready: true, on: [], dependsOn: [], ...o,
});
const names = new Map<string, string>();
const check = (room: RoomEntry[], o: { atWork?: { jobId: string; repo?: string }[]; changed?: string[]; related?: string[][]; pending?: string[] } = {}) => routineCheck({
  room, atWork: o.atWork ?? [], changed: new Set(o.changed ?? room.map((e) => e.jobId)), names,
  related: (o.related ?? []).map((jobIds) => ({ link: { kind: 'pull-request', ref: 'octo/app#9' }, jobIds })) as Parameters<typeof routineCheck>[0]['related'], pending: new Set(o.pending ?? []),
});

describe('the routine check (issue #3580)', () => {
  it('promotes a ready job alone in its repository, with no agent', () => {
    expect(check([entry('j1'), entry('j2', { repo: 'octo/lib' })])).toEqual({
      acts: [{ kind: 'promote', jobId: 'j1', reason: ROUTINE_PROMOTE_REASON }, { kind: 'promote', jobId: 'j2', reason: ROUTINE_PROMOTE_REASON }], judgment: [],
    });
  });

  it('proposes nothing for a job anything but the default holds, and asks no agent when it is alone', () => {
    expect(check([entry('j1', { kind: 'wait-tag', reason: 'tagged' }), entry('j2', { repo: undefined, kind: 'held', reason: 'held' })])).toEqual({ acts: [], judgment: [] });
  });

  it('asks an agent for a changed job with another job of its repository in the room or at work, or a related Signal', () => {
    const r = check([entry('j1'), entry('j2'), entry('j3', { repo: 'OCTO/lib' }), entry('j4', { repo: 'octo/web' })], {
      atWork: [{ jobId: 'w1', repo: 'octo/lib' }], related: [['j4', 'w9']],
    });
    expect(r.acts).toEqual([]);
    expect(r.judgment).toEqual([
      'job j1: 1 other job(s) of its repository in the room', 'job j2: 1 other job(s) of its repository in the room',
      'job j3: 1 of its repository at work', 'job j4: its Signal shares an entity with another job',
    ]);
  });

  it('asks no agent for a job that did not change, and promotes a clear job again only when no act of it waits for a person', () => {
    expect(check([entry('j1'), entry('j2')], { changed: [] })).toEqual({ acts: [], judgment: [] });
    expect(check([entry('j1')], { changed: [], pending: ['j1'] })).toEqual({ acts: [], judgment: [] });
    expect(check([entry('j1')], { changed: [] }).acts).toHaveLength(1);
  });

  it('keeps at most MAX_JUDGMENTS lines', () => {
    const room = Array.from({ length: MAX_JUDGMENTS + 5 }, (_, i) => entry(`j${i}`));
    const r = check(room);
    expect(r.judgment).toHaveLength(MAX_JUDGMENTS);
    expect(r.judgment.at(-1)).toBe('and 6 more');
  });

  it('names the jobs of the room that entered or changed since the baseline', () => {
    const before = watcherContext({ room: [entry('j1'), entry('j2')], atWork: [], settings: DEFAULT_ROOM_WATCHER });
    const now = watcherContext({ room: [entry('j1'), entry('j2', { priority: 80 }), entry('j3')], atWork: [], settings: DEFAULT_ROOM_WATCHER });
    expect([...changedInRoom(before, now)]).toEqual(['j2', 'j3']);
    expect([...changedInRoom(undefined, now)]).toEqual(['j1', 'j2', 'j3']);
  });

  it('counts the quiet hours as what the watcher reads, so their end is a change', () => {
    const room = [entry('j1')];
    const loud = watcherContext({ room, atWork: [], settings: DEFAULT_ROOM_WATCHER });
    const quiet = watcherContext({ room, atWork: [], settings: DEFAULT_ROOM_WATCHER, quiet: true });
    expect(sameContext(loud, quiet)).toBe(false);
    expect(fingerprintOf(loud)).not.toBe(fingerprintOf(quiet));
    expect(contextChanges(quiet, loud, names)).toEqual(['the quiet hours ended']);
    expect(contextOf(JSON.parse(JSON.stringify(quiet)))).toEqual(quiet);
    expect(loud).not.toHaveProperty('quiet');
  });
});
