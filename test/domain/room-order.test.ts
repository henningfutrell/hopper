// Issue #3374 part 2: the room's ordering snapshots — a snapshot only on a change of context, each job's place and the
// reasons for it, where it was before, and what changed.
import { describe, expect, it } from 'vitest';
import { headOf, jobPlaces, MAX_ORDER_CHANGES, nextSnapshot, orderContext, orderFingerprint, reasonsOf } from '../../src/domain/room-order.ts';
import type { RoomEntry } from '../../src/domain/waiting-room.ts';

const entry = (jobId: string, o: Partial<RoomEntry> = {}): RoomEntry => ({
  jobId, title: `Job ${jobId}`, repo: 'octo/app', number: Number(jobId.slice(1)), source: 'github', priority: 50, queuedAt: '2026-12-02T10:00:00.000Z',
  kind: 'default', reason: 'waiting room: the default is to wait', ready: true, on: [], dependsOn: [], ...o,
});
const AT = '2026-12-14T10:00:00.000Z', LATER = '2026-12-14T11:00:00.000Z';

describe('ordering snapshots (issue #3374 part 2)', () => {
  it('makes the first snapshot, version 1, with each job in the room order and its reasons', () => {
    const s = nextSnapshot({ room: [entry('j1', { roomRank: 0 }), entry('j2', { priority: 75, level: 'high' })], order: 'priority', at: AT })!;
    expect(s).toMatchObject({ version: 1, at: AT, order: 'priority', changed: ['the first snapshot'] });
    expect(s.fingerprint).toBe(orderFingerprint(s.context));
    expect(s.jobs.map((p) => [p.jobId, p.position])).toEqual([['j1', 1], ['j2', 2]]);
    expect(s.jobs[0]!.reasons.map((r) => r.code)).toEqual(['room-order', 'priority', 'age', 'default']);
    expect(s.jobs[1]!.reasons[0]).toEqual({ code: 'priority', text: 'priority 75 (level high): higher priority goes first' });
    expect(s.jobs[0]!.from).toBeUndefined();
  });

  it('makes no snapshot while the context is the same: an unchanged room, a new last act or ready flag', () => {
    const before = nextSnapshot({ room: [entry('j1'), entry('j2')], order: 'priority', at: AT })!;
    expect(nextSnapshot({ room: [entry('j1'), entry('j2')], order: 'priority', before, at: LATER })).toBeUndefined();
    expect(nextSnapshot({ room: [entry('j1', { lastAct: { id: 'a' } as RoomEntry['lastAct'] }), entry('j2', { ready: false })], order: 'priority', before, at: LATER })).toBeUndefined();
  });

  it('makes the next version on a change, with where each job was, the jobs that changed and the change in words', () => {
    const before = nextSnapshot({ room: [entry('j1'), entry('j2'), entry('j3')], order: 'priority', at: AT })!;
    const s = nextSnapshot({ room: [entry('j2', { priority: 90 }), entry('j1'), entry('j4')], order: 'priority', before, at: LATER, cause: { event: 'job.queued', jobId: 'j4' } })!;
    expect(s).toMatchObject({ version: 2, cause: { event: 'job.queued', jobId: 'j4' } });
    expect(s.changed).toEqual(['changed in the room: octo/app#2', 'entered the room: octo/app#4', 'left the room: octo/app#3']);
    expect(s.jobs.map((p) => [p.jobId, p.position, p.from, p.changed])).toEqual([['j2', 1, 2, true], ['j1', 2, 1, undefined], ['j4', 3, undefined, undefined]]);
    expect(headOf(s)).toMatchObject({ version: 2, jobs: 3, changed: s.changed });
  });

  it('changes with the room order setting', () => {
    const before = nextSnapshot({ room: [entry('j1')], order: 'priority', at: AT })!;
    const s = nextSnapshot({ room: [entry('j1')], order: 'oldest', before, at: LATER })!;
    expect(s.changed).toEqual(['the room order setting changed']);
    expect(s.jobs[0]!.reasons.map((r) => r.code)).toEqual(['age', 'default']);
  });

  it('names what holds a job: a dependency, a person, a wait tag, a join', () => {
    const dep = { repo: 'octo/app', number: 9, url: 'u', state: 'open' as const };
    expect(reasonsOf(entry('j1', { kind: 'blocked', on: ['octo/app#9'], dependsOn: [dep] }), 'priority').at(-1)).toEqual({ code: 'blocked', text: 'blocked on octo/app#9' });
    expect(reasonsOf(entry('j1', { kind: 'held' }), 'priority').at(-1)).toEqual({ code: 'held', text: 'held by a person' });
    expect(reasonsOf(entry('j1', { kind: 'wait-tag', reason: 'waiting room: tagged hopper:wait' }), 'priority').at(-1)!.text).toBe('waiting room: tagged hopper:wait');
    expect(reasonsOf(entry('j1', { joinedInto: 'abcdef123456' }), 'priority').at(-1)).toEqual({ code: 'joined', text: 'joined into job abcdef12' });
  });

  it('keeps at most MAX_ORDER_CHANGES lines of change', () => {
    const before = nextSnapshot({ room: [], order: 'priority', at: AT })!;
    const room = Array.from({ length: 30 }, (_, i) => entry(`j${i + 1}`));
    const s = nextSnapshot({ room, order: 'priority', before, at: LATER })!;
    expect(s.changed).toHaveLength(MAX_ORDER_CHANGES);
    expect(s.changed.at(-1)).toBe('and 11 more');
  });

  it('reads one job across the history, with no place where it was not in the room', () => {
    const a = nextSnapshot({ room: [entry('j1')], order: 'priority', at: AT })!;
    const b = nextSnapshot({ room: [entry('j2'), entry('j1')], order: 'priority', before: a, at: LATER })!;
    const c = nextSnapshot({ room: [entry('j2')], order: 'priority', before: b, at: LATER })!;
    expect(jobPlaces([c, b, a], 'j1').map((x) => [x.version, x.place?.position])).toEqual([[3, undefined], [2, 2], [1, 1]]);
    expect(orderContext([entry('j1')], 'priority')).toEqual(a.context);
  });
});
