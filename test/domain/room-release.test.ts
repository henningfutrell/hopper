// Issue #3555: a person's release or accept of a job in the waiting room ends every hold but an open dependency. A
// dependency closed with no merged change flags the job for a person; the release overrides it. Pure.
import { describe, expect, it } from 'vitest';
import type { Job } from '../../src/domain/types.ts';
import { DEFAULT_WAITING_ROOM, dependencyCycles, releasedDependencies, roomHoldOf, type RoomDependency, type WaitingRoomSettings } from '../../src/domain/waiting-room.ts';

const dep = (number: number, state: RoomDependency['state'] = 'open', o: Partial<RoomDependency> = {}): RoomDependency => ({ repo: 'octo/app', number, url: `https://github.com/octo/app/issues/${number}`, state, ...o });
const job = (dependsOn: RoomDependency[], o: Partial<Pick<Job, 'id' | 'roomReleased' | 'roomHeld'>> & { labels?: string[]; number?: number } = {}): Pick<Job, 'id' | 'source' | 'dependsOn' | 'roomReleased' | 'roomHeld'> => ({
  id: o.id ?? 'j1', dependsOn,
  source: { source: 'github', kind: 'github-account', key: `https://github.com/octo/app/issues/${o.number ?? 1}`, repo: 'octo/app', number: o.number ?? 1, labels: o.labels ?? ['hopper'] },
  ...(o.roomReleased ? { roomReleased: o.roomReleased } : {}), ...(o.roomHeld ? { roomHeld: o.roomHeld } : {}),
});
const room: WaitingRoomSettings = DEFAULT_WAITING_ROOM;

describe('a released job in the waiting room (issue #3555)', () => {
  it('stays blocked on its open dependencies, and on nothing else: not the default, not a wait tag', () => {
    expect(roomHoldOf(job([dep(30), dep(29, 'ended')], { roomReleased: 'Pat', labels: ['hopper', 'hopper:wait'] }), room)).toEqual({
      kind: 'blocked', reason: 'waiting room: blocked on octo/app#30; released by Pat, it goes on when they end', on: ['octo/app#30'],
    });
    expect(roomHoldOf(job([dep(30, 'ended')], { roomReleased: 'Pat' }), room)).toBeUndefined();
    expect(roomHoldOf(job([dep(30)], { roomReleased: 'Pat' }), { ...room, dependencyHolds: false })).toBeUndefined();
  });

  it('a person\'s later hold wins over the release', () => {
    expect(roomHoldOf(job([dep(30)], { roomReleased: 'Pat', roomHeld: true }), room)?.kind).toBe('held');
  });
});

describe('a dependency closed with no merged change (issue #3555)', () => {
  it('flags the job for a person; it does not count as met', () => {
    expect(roomHoldOf(job([dep(30, 'unmerged')]), room)).toEqual({
      kind: 'flagged', reason: 'waiting room: flagged for a person: octo/app#30 closed with no merged change; release it to go on without it', on: ['octo/app#30'],
    });
  });

  it('a release overrides it, and one that cannot be read, but never an open one', () => {
    const released = releasedDependencies(job([dep(30, 'unmerged'), dep(31, 'not_found'), dep(32), dep(33, 'ended')]), 'Pat', new Set());
    expect(released).toEqual([dep(30, 'unmerged', { overriddenBy: 'Pat' }), dep(31, 'not_found', { overriddenBy: 'Pat' }), dep(32), dep(33, 'ended')]);
    expect(roomHoldOf(job(released!, { roomReleased: 'Pat' }), room)?.on).toEqual(['octo/app#32']);
    expect(roomHoldOf(job(released!.filter((d) => d.number !== 32), { roomReleased: 'Pat' }), room)).toBeUndefined();
  });

  it('a release of a job on a cycle overrides its open dependencies, so the cycle ends', () => {
    const a = job([dep(2)], { id: 'a', number: 1 });
    const b = job([dep(1)], { id: 'b', number: 2 });
    const cycles = dependencyCycles([a, b]);
    const released = releasedDependencies(a, 'Pat', cycles);
    expect(released).toEqual([dep(2, 'open', { overriddenBy: 'Pat' })]);
    expect(roomHoldOf(job(released!, { id: 'a', roomReleased: 'Pat' }), room)).toBeUndefined();
    expect([...dependencyCycles([{ ...a, dependsOn: released }, b])]).toEqual([]);
  });
});
