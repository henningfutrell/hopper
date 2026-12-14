// Issue #3374: the waiting room watcher's context fingerprint — what a run reads, as hashes; which changes count; the change
// in words; and the context a run leaves, so its own acts start no run.
import { describe, expect, it } from 'vitest';
import { contextAfterRun, contextChanges, contextOf, fingerprintOf, MAX_CHANGES, sameContext, watcherContext, type ContextWork } from '../../src/domain/room-watcher-context.ts';
import { DEFAULT_ROOM_WATCHER } from '../../src/domain/room-watcher.ts';
import type { RoomEntry } from '../../src/domain/waiting-room.ts';

const entry = (jobId: string, o: Partial<RoomEntry> = {}): RoomEntry => ({
  jobId, title: `Job ${jobId}`, repo: 'octo/app', number: Number(jobId.slice(1)), source: 'github', priority: 50, queuedAt: '2026-12-02T10:00:00.000Z',
  kind: 'default', reason: 'waiting room: waits for a person', ready: true, on: [], dependsOn: [], ...o,
});
const work = (jobId: string, labels: string[] = []): ContextWork => ({ jobId, repo: 'octo/app', number: 100, title: 'Busy', labels });
const ctx = (room: RoomEntry[], atWork = [work('w1')], settings = DEFAULT_ROOM_WATCHER) => watcherContext({ room, atWork, settings });

describe('the watcher context (issue #3374)', () => {
  it('is the same for the same room, whatever the order of labels or the last act', () => {
    const a = ctx([entry('j1'), entry('j2')], [work('w1', ['a', 'b'])]);
    const b = ctx([entry('j1', { lastAct: { id: 'x' } as RoomEntry['lastAct'] }), entry('j2', { ready: false })], [work('w1', ['b', 'a'])]);
    expect(sameContext(a, b)).toBe(true);
    expect(fingerprintOf(a)).toBe(fingerprintOf(b));
  });

  it('changes with what a run reads: a job in or out, its priority, hold, dependency or rank, and the setting', () => {
    const base = ctx([entry('j1')]);
    for (const other of [
      ctx([entry('j1'), entry('j2')]), ctx([]), ctx([entry('j1', { priority: 75 })]), ctx([entry('j1', { kind: 'wait-tag', reason: 'tagged' })]),
      ctx([entry('j1', { dependsOn: [{ repo: 'octo/app', number: 9, url: 'u', state: 'ended' }] })]), ctx([entry('j1', { roomRank: 0 })]),
      ctx([entry('j1', { title: 'New title' })]), ctx([entry('j1')], [work('w1')], { ...DEFAULT_ROOM_WATCHER, level: 'advisory' }),
    ]) {
      expect(sameContext(base, other)).toBe(false);
      expect(fingerprintOf(base)).not.toBe(fingerprintOf(other));
    }
  });

  it('counts the jobs at work only while the room holds a ready job, and never one with no issue', () => {
    const ready = ctx([entry('j1')]);
    expect(sameContext(ready, ctx([entry('j1')], []))).toBe(false);
    expect(sameContext(ready, ctx([entry('j1')], [work('w1'), { jobId: 'q1' }]))).toBe(true);
    const held = ctx([entry('j1', { kind: 'held', reason: 'held' })]);
    expect(sameContext(held, ctx([entry('j1', { kind: 'held', reason: 'held' })], []))).toBe(true);
  });

  it('says what changed, by issue, at most MAX_CHANGES lines', () => {
    const names = new Map([['j1', 'octo/app#1'], ['j2', 'octo/app#2'], ['w2', 'octo/app#100']]);
    expect(contextChanges(undefined, ctx([entry('j1')]), names)).toEqual(['no fingerprint of an earlier run']);
    expect(contextChanges(ctx([entry('j1'), entry('j3')]), ctx([entry('j1', { priority: 1 }), entry('j2')], [work('w2')], { ...DEFAULT_ROOM_WATCHER, model: 'm' }), names)).toEqual([
      'changed in the room: octo/app#1', 'entered the room: octo/app#2', 'left the room: job j3', 'started work: octo/app#100', 'ended work: job w1', 'the watcher setting changed',
    ]);
    expect(contextChanges(ctx([entry('j1')]), ctx([entry('j1', { kind: 'held', reason: 'held' })]), names)).toEqual(['changed in the room: octo/app#1', 'the room holds no ready job']);
    const many = Array.from({ length: 30 }, (_, i) => entry(`j${i + 10}`));
    const lines = contextChanges(ctx([]), ctx(many), names);
    expect(lines).toHaveLength(MAX_CHANGES);
    expect(lines.at(-1)).toBe('and 12 more');
  });

  it('leaves, after a run, each job its applied acts named as it is now, and every other job as the run read it', () => {
    const started = ctx([entry('j1'), entry('j2')]);
    const promoted = ctx([entry('j2')]);
    expect(sameContext(contextAfterRun(started, promoted, new Set(['j1'])), promoted)).toBe(true);
    const meanwhile = ctx([entry('j2', { priority: 99 })]);
    expect(sameContext(contextAfterRun(started, meanwhile, new Set(['j1'])), meanwhile)).toBe(false);
    expect(contextAfterRun(started, promoted, new Set())).toBe(started);
  });

  it('reads a context kept in an event, and none from a run before it', () => {
    const c = ctx([entry('j1')]);
    expect(contextOf(JSON.parse(JSON.stringify(c)))).toEqual(c);
    expect(contextOf(undefined)).toBeUndefined();
    expect(contextOf({ room: {}, atWork: {}, settings: 1, ready: true })).toBeUndefined();
  });
});
