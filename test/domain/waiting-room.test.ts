// Issue #3025: the waiting room — the hopper's pre-queue. A job the gate would auto-accept waits there by default, or
// while it carries the wait tag, or while an issue it depends on is open; the hot tag sends it on. Pure.
import { describe, expect, it } from 'vitest';
import type { Job } from '../../src/domain/types.ts';
import {
  DEFAULT_WAITING_ROOM, dependenciesIn, dependencyCycles, effectiveRoom, levelOf, planDependenciesOf, roomHoldOf, roomLabelChange, sortRoom, waitingRoomProblem, type RoomDependency, type RoomEntry, type WaitingRoomSettings,
} from '../../src/domain/waiting-room.ts';

const job = (o: { id?: string; labels?: string[]; repo?: string; number?: number; source?: string; dependsOn?: RoomDependency[]; roomHeld?: true; tend?: true }): Pick<Job, 'id' | 'source' | 'dependsOn' | 'roomHeld' | 'spec'> => {
  const repo = o.repo ?? 'octo/app';
  const number = o.number ?? 1;
  return {
    id: o.id ?? 'j1',
    spec: { executor: 'test', payload: {}, ...(o.tend ? { tend: true as const } : {}) },
    source: { source: o.source ?? 'github', kind: 'github-account', key: `https://github.com/${repo}/issues/${number}`, repo, number, labels: o.labels ?? ['hopper'] },
    ...(o.dependsOn ? { dependsOn: o.dependsOn } : {}),
    ...(o.roomHeld ? { roomHeld: o.roomHeld } : {}),
  };
};
const dep = (repo: string, number: number, state: RoomDependency['state'] = 'open'): RoomDependency => ({ repo, number, url: `https://github.com/${repo}/issues/${number}`, state });
const launch: WaitingRoomSettings = { ...DEFAULT_WAITING_ROOM, disposition: 'auto-launch' };

describe('what an issue depends on (issue #3025)', () => {
  it('reads Depends on and Blocked by lines: #N in its own repository, owner/repo#N, and links', () => {
    const body = 'Some work.\n\nDepends on #12 and #13\nBlocked by: octo/lib#4, https://github.com/octo/ui/issues/9\nSee #99 for context.';
    expect(dependenciesIn(body, 'octo/app', 1)).toEqual([dep('octo/app', 12), dep('octo/app', 13), dep('octo/lib', 4), dep('octo/ui', 9)]);
  });

  it('is case blind, names each issue once, and never the issue itself', () => {
    expect(dependenciesIn('depends on #5\nDEPENDS ON #5, #1', 'octo/app', 1)).toEqual([dep('octo/app', 5)]);
  });

  it('names nothing when the text has no such line, or no repository to put a bare #N in', () => {
    expect(dependenciesIn('Related: #4. Part of #7.', 'octo/app', 1)).toEqual([]);
    expect(dependenciesIn('Depends on #4', undefined, undefined)).toEqual([]);
  });
});

describe('the settings that apply to a job (issue #3025)', () => {
  it('a source override wins over a repository one, which wins over its organisation\'s', () => {
    const s: WaitingRoomSettings = {
      ...DEFAULT_WAITING_ROOM,
      overrides: [
        { scope: 'org', name: 'octo', disposition: 'auto-launch', waitLabels: ['hold-it'] },
        { scope: 'repo', name: 'octo/app', hotLabels: ['fast'] },
        { scope: 'source', name: 'work', disposition: 'wait' },
      ],
    };
    expect(effectiveRoom(s, job({ source: 'github' }))).toMatchObject({ disposition: 'auto-launch', waitLabels: ['hold-it'], hotLabels: ['fast'] });
    expect(effectiveRoom(s, job({ source: 'work' }))).toMatchObject({ disposition: 'wait', waitLabels: ['hold-it'], hotLabels: ['fast'] });
    expect(effectiveRoom(s, job({ repo: 'other/app' }))).toMatchObject({ disposition: 'wait', waitLabels: ['hopper:wait', 'wait'], hotLabels: ['hopper:hot', 'hot'] });
  });
});

describe('why a job waits in the room (issue #3025)', () => {
  it('by default every job waits; the hot tag sends it on', () => {
    expect(roomHoldOf(job({}), DEFAULT_WAITING_ROOM)).toEqual({ kind: 'default', reason: 'waiting room: the default is to wait; release it, or tag it hopper:hot' });
    expect(roomHoldOf(job({ labels: ['hopper', 'hopper:hot'] }), DEFAULT_WAITING_ROOM)).toBeUndefined();
    expect(roomHoldOf(job({ labels: ['HOT'] }), DEFAULT_WAITING_ROOM)).toBeUndefined();
  });

  it('auto-launch lets a job go, but the wait tag holds it, and wins over the hot tag', () => {
    expect(roomHoldOf(job({}), launch)).toBeUndefined();
    expect(roomHoldOf(job({ labels: ['wait'] }), launch)).toEqual({ kind: 'wait-tag', reason: 'waiting room: tagged wait' });
    expect(roomHoldOf(job({ labels: ['hopper:wait', 'hopper:hot'] }), launch)).toEqual({ kind: 'wait-tag', reason: 'waiting room: tagged hopper:wait (it wins over hopper:hot)' });
  });

  it('a job blocked on an open issue waits until it ends, though hot; dependency holds can be turned off', () => {
    const blocked = job({ labels: ['hopper:hot'], dependsOn: [dep('octo/app', 4), dep('octo/lib', 2, 'ended')] });
    expect(roomHoldOf(blocked, launch)).toEqual({ kind: 'blocked', reason: 'waiting room: blocked on octo/app#4', on: ['octo/app#4'] });
    expect(roomHoldOf(job({ dependsOn: [dep('octo/app', 4, 'ended')] }), launch)).toBeUndefined();
    expect(roomHoldOf(blocked, { ...launch, dependencyHolds: false })).toBeUndefined();
  });

  it('a missing upstream or a cycle is flagged for a person, not launched', () => {
    expect(roomHoldOf(job({ dependsOn: [dep('octo/app', 404, 'not_found')] }), launch)).toEqual({ kind: 'flagged', reason: 'waiting room: flagged for a person: octo/app#404 cannot be read', on: ['octo/app#404'] });
    expect(roomHoldOf(job({ dependsOn: [dep('octo/app', 2)] }), launch, new Set(['j1']))).toEqual({ kind: 'flagged', reason: 'waiting room: flagged for a person: its dependencies make a cycle', on: ['octo/app#2'] });
  });

  it('a tend job never waits; a direct job does not wait by default, but a wait tag holds it', () => {
    expect(roomHoldOf(job({ tend: true, labels: ['hopper:wait'], dependsOn: [dep('octo/app', 4)] }), DEFAULT_WAITING_ROOM)).toBeUndefined();
    expect(roomHoldOf(job({ source: 'direct' }), DEFAULT_WAITING_ROOM)).toBeUndefined();
    expect(roomHoldOf(job({ source: 'direct', labels: ['wait'] }), DEFAULT_WAITING_ROOM)?.kind).toBe('wait-tag');
  });

  it('a person\'s hold keeps it, whatever else', () => {
    expect(roomHoldOf(job({ roomHeld: true, labels: ['hopper:hot'] }), launch)).toEqual({ kind: 'held', reason: 'waiting room: held by a person' });
  });
});

describe('dependency cycles among waiting jobs (issue #3025)', () => {
  it('names each job on a cycle, and none on a chain', () => {
    const a = job({ id: 'a', number: 1, dependsOn: [dep('octo/app', 2)] });
    const b = job({ id: 'b', number: 2, dependsOn: [dep('octo/app', 3)] });
    const c = job({ id: 'c', number: 3, dependsOn: [dep('octo/app', 1)] });
    const d = job({ id: 'd', number: 4, dependsOn: [dep('octo/app', 1)] });
    expect([...dependencyCycles([a, b, c, d])].sort()).toEqual(['a', 'b', 'c']);
    expect([...dependencyCycles([a, b, d])]).toEqual([]);
  });
});

describe('the settings a person sends (issue #3025)', () => {
  it('refuses a label with spaces at its ends, an empty one, and two overrides of one scope and name', () => {
    expect(waitingRoomProblem(DEFAULT_WAITING_ROOM)).toBeUndefined();
    expect(waitingRoomProblem({ ...DEFAULT_WAITING_ROOM, waitLabels: [' wait'] })).toBe('a label has no spaces at its ends and is not empty: " wait"');
    expect(waitingRoomProblem({ ...DEFAULT_WAITING_ROOM, overrides: [{ scope: 'repo', name: 'octo/app' }, { scope: 'repo', name: 'Octo/App' }] })).toBe('repo octo/app has two overrides');
  });
});

describe('roomLabelChange (issue #3025, part 3)', () => {
  const s = DEFAULT_WAITING_ROOM;
  const job = (labels: string[], roomHeld?: true) => ({ source: { source: 'gh', kind: 'github', key: 'k', repo: 'octo/app', labels }, ...(roomHeld ? { roomHeld } : {}) }) as unknown as Parameters<typeof roomLabelChange>[0];
  it('a hold adds the first wait label name, unless the job carries a wait tag', () => {
    expect(roomLabelChange(job(['hopper']), s, 'hold')).toEqual({ add: ['hopper:wait'], remove: [] });
    expect(roomLabelChange(job(['hopper', 'Wait']), s, 'hold')).toEqual({ add: [], remove: [] });
    expect(roomLabelChange(job(['hopper']), { ...s, waitLabels: [] }, 'hold')).toEqual({ add: [], remove: [] });
  });
  it('a release removes each wait tag the job carries, and the one its hold added', () => {
    expect(roomLabelChange(job(['hopper', 'wait']), s, 'release')).toEqual({ add: [], remove: ['wait'] });
    expect(roomLabelChange(job(['hopper'], true), s, 'release')).toEqual({ add: [], remove: ['hopper:wait'] });
    expect(roomLabelChange(job(['hopper', 'hopper:wait'], true), s, 'release')).toEqual({ add: [], remove: ['hopper:wait'] });
    expect(roomLabelChange(job(['hopper']), s, 'release')).toEqual({ add: [], remove: [] });
  });
});

describe('plan step dependencies (issue #3025, part 4)', () => {
  const task = (id: string, dependsOn: string[], closed: string[] = [], under: string[] = []) => ({
    id, repo: id.split('#')[0]!, number: Number(id.split('#')[1]), title: id, url: `https://github.com/${id.replace('#', '/issues/')}`,
    dependsOn, issues: [id, ...under].map((i) => ({ id: i, url: '', closed: closed.includes(i) })),
  });
  const plan = (tasks: ReturnType<typeof task>[]) => ({ pieces: [{ id: 'octo/app#1', repo: 'octo/app', number: 1, title: '', url: '', tasks }] });
  it('the blockers of a plan task hold its issue and each issue under it, after the ones its text names, each once', () => {
    const plans = [plan([task('octo/app#2', []), task('octo/app#3', ['octo/app#2', 'octo/lib#7'], [], ['octo/app#4'])])];
    expect(planDependenciesOf(plans, 'octo/app', 3)).toEqual([dep('octo/app', 2), dep('octo/lib', 7)]);
    expect(planDependenciesOf(plans, 'Octo/App', 4, [dep('octo/lib', 7)])).toEqual([dep('octo/lib', 7), dep('octo/app', 2)]);
    expect(planDependenciesOf(plans, 'octo/app', 2)).toEqual([]);
    expect(planDependenciesOf(plans, 'octo/app', 9)).toEqual([]);
  });
  it('a blocker the plan read closed as completed, or the issue itself, holds nothing', () => {
    const plans = [plan([task('octo/app#2', [], ['octo/app#2']), task('octo/app#3', ['octo/app#2', 'octo/app#3'])])];
    expect(planDependenciesOf(plans, 'octo/app', 3)).toEqual([]);
  });
});

describe('priority levels and the room order (issue #3025, part 4)', () => {
  const levels = DEFAULT_WAITING_ROOM.priorityLevels;
  it('a priority is the level with the highest floor at or below it', () => {
    expect(levels.map((l) => l.name)).toEqual(['high', 'normal', 'low']);
    expect(levelOf(90, levels)).toBe('high');
    expect(levelOf(75, levels)).toBe('high');
    expect(levelOf(50, levels)).toBe('normal');
    expect(levelOf(0, levels)).toBe('low');
    expect(levelOf(10, [{ name: 'urgent', min: 80 }])).toBeUndefined();
  });
  const entry = (jobId: string, priority: number, queuedAt: string, roomRank?: number) => ({ jobId, priority, queuedAt, ...(roomRank !== undefined ? { roomRank } : {}) }) as RoomEntry;
  const room = [entry('a', 10, '2026-01-01'), entry('b', 90, '2026-01-03'), entry('c', 50, '2026-01-02'), entry('d', 10, '2026-01-04', 0)];
  it('the room order first, then by priority, or by age alone when the order is oldest', () => {
    expect(sortRoom(room, 'priority').map((e) => e.jobId)).toEqual(['d', 'b', 'c', 'a']);
    expect(sortRoom(room, 'oldest').map((e) => e.jobId)).toEqual(['d', 'a', 'c', 'b']);
  });
  it('refuses a level with no name, two levels of one name or one floor, and a floor out of 0 to 100', () => {
    expect(waitingRoomProblem({ ...DEFAULT_WAITING_ROOM, priorityLevels: [{ name: '', min: 1 }] })).toBe('a priority level has a name with no spaces at its ends: ""');
    expect(waitingRoomProblem({ ...DEFAULT_WAITING_ROOM, priorityLevels: [{ name: 'a', min: 1 }, { name: 'A', min: 2 }] })).toBe('two priority levels are named a');
    expect(waitingRoomProblem({ ...DEFAULT_WAITING_ROOM, priorityLevels: [{ name: 'a', min: 1 }, { name: 'b', min: 1 }] })).toBe('two priority levels start at 1');
    expect(waitingRoomProblem({ ...DEFAULT_WAITING_ROOM, priorityLevels: [{ name: 'a', min: 101 }] })).toBe('priority level a starts at a whole number from 0 to 100');
  });
});
