// Issue #3177 part 3: a conductor delegates worker jobs. A turn asks for workers on HOPPER_DELEGATE lines of its answer; the
// asks are checked (a title and a brief, a repository the conductor allows, no more than its room); a worker that ended, or
// that passed its wait, wakes the conductor's next turn, no sooner than the wake gap; the brief lists its workers and says
// how to ask. Pure.
import { describe, expect, it } from 'vitest';
import { conductorBrief, conductorProblem, DELEGATE_LINE, delegationsOf, DEFAULT_CONDUCTOR, nextWake, workersRoom, type Conductor, type ConductorInput, type ConductorWorker } from '../../src/domain/conductors.ts';

const T0 = '2026-12-03T10:00:00.000Z';
const at = (minutes: number): Date => new Date(Date.parse(T0) + minutes * 60_000);
const iso = (minutes: number): string => at(minutes).toISOString();
const input = (o: Partial<ConductorInput> = {}): ConductorInput => ({ ...DEFAULT_CONDUCTOR, name: 'ops', role: 'ops triage', goal: 'Keep the alerts quiet.', ...o });
const conductor = (o: Partial<Conductor> = {}): Conductor => ({
  ...input({ enabled: true, wakeOn: [], maxWorkers: 2, workerRepos: ['octo/app'] }), id: 'c1', createdBy: 'Pat', createdAt: T0, updatedAt: T0, enabledAt: T0, ...o,
});
const worker = (o: Partial<ConductorWorker> = {}): ConductorWorker => ({ jobId: 'w1', title: 'Fix the flaky check', turnJobId: 't1', startedAt: iso(1), waitUntil: iso(1 + 24 * 60), ...o });
const none = new Set<string>();
const line = (o: unknown): string => `${DELEGATE_LINE} ${JSON.stringify(o)}`;

describe('a conductor\'s delegation setting (issue #3177 part 3)', () => {
  it('delegates nothing by default', () => {
    expect(DEFAULT_CONDUCTOR).toMatchObject({ maxWorkers: 0, workerRepos: [], workerWaitHours: 24 });
    expect(workersRoom(conductor({ maxWorkers: undefined }))).toBe(0);
  });

  it('refuses more workers than the bound, a wait out of range, and a repository that is no owner/name', () => {
    expect(conductorProblem(input({ maxWorkers: 6 }), [])).toMatch(/workers/);
    expect(conductorProblem(input({ maxWorkers: -1 }), [])).toMatch(/workers/);
    expect(conductorProblem(input({ workerWaitHours: 0 }), [])).toMatch(/wait/);
    expect(conductorProblem(input({ workerWaitHours: 169 }), [])).toMatch(/wait/);
    expect(conductorProblem(input({ workerRepos: ['octo'] }), [])).toMatch(/octo/);
    expect(conductorProblem(input({ workerRepos: ['octo/app', 'octo/app'] }), [])).toMatch(/twice/);
    expect(conductorProblem(input({ maxWorkers: 5, workerRepos: ['octo/app'], workerWaitHours: 168 }), [])).toBeUndefined();
  });

  it('has room for its bound less the workers at work', () => {
    expect(workersRoom(conductor())).toBe(2);
    expect(workersRoom(conductor({ workers: [worker(), worker({ jobId: 'w2', endedAt: iso(5), outcome: 'finished' })] }))).toBe(1);
  });
});

describe('the asks of a turn\'s answer (issue #3177 part 3)', () => {
  it('takes each HOPPER_DELEGATE line, and keeps the rest as the report', () => {
    const answer = ['The release branch is red.', line({ title: 'Fix the flaky check', brief: 'Make test X pass.', repo: 'octo/app' }), line({ title: 'Look at the logs', brief: 'Read them.' }), 'Nothing else.'].join('\n');
    const out = delegationsOf(answer, conductor());
    expect(out.asks).toEqual([{ title: 'Fix the flaky check', brief: 'Make test X pass.', repo: 'octo/app' }, { title: 'Look at the logs', brief: 'Read them.' }]);
    expect(out.refused).toEqual([]);
    expect(out.report).toBe('The release branch is red.\nNothing else.');
  });

  it('refuses an ask with no title or brief, of a repository it does not allow, not JSON, and past its room', () => {
    const answer = [
      line({ title: '', brief: 'x' }), line({ title: 'a', brief: 'b', repo: 'evil/repo' }), `${DELEGATE_LINE} not json`,
      line({ title: 'one', brief: 'b' }), line({ title: 'two', brief: 'b' }), line({ title: 'three', brief: 'b' }),
    ].join('\n');
    const out = delegationsOf(answer, conductor());
    expect(out.asks.map((a) => a.title)).toEqual(['one', 'two']);
    expect(out.refused).toHaveLength(4);
    expect(out.refused.join(' ')).toMatch(/evil\/repo/);
    expect(out.refused.join(' ')).toMatch(/room/);
  });

  it('takes no ask from a conductor that delegates nothing', () => {
    const out = delegationsOf(line({ title: 'a', brief: 'b' }), conductor({ maxWorkers: 0 }));
    expect(out.asks).toEqual([]);
    expect(out.refused).toHaveLength(1);
  });
});

describe('the wake on a worker (issue #3177 part 3)', () => {
  const ended = { jobId: 't1', trigger: 'person' as const, startedAt: iso(0), endedAt: iso(1) };

  it('stays parked while its workers are at work', () => {
    expect(nextWake({ conductor: conductor({ lastTurn: ended, workers: [worker()] }), events: [], ownJobs: none, now: at(30) })).toBeUndefined();
  });

  it('takes a turn when a worker ended, no sooner than the wake gap, and once', () => {
    const c = conductor({ lastTurn: ended, wakeGapMinutes: 5, workers: [worker({ endedAt: iso(2), outcome: 'finished' })] });
    expect(nextWake({ conductor: c, events: [], ownJobs: none, now: at(3) })).toBeUndefined();
    expect(nextWake({ conductor: c, events: [], ownJobs: none, now: at(5) })).toEqual({ kind: 'turn', trigger: 'workers', changes: [] });
    const told = conductor({ lastTurn: ended, workers: [worker({ endedAt: iso(2), outcome: 'finished', reportedAt: iso(5) })] });
    expect(nextWake({ conductor: told, events: [], ownJobs: none, now: at(10) })).toBeUndefined();
  });

  it('takes a turn when a worker passed its wait', () => {
    const c = conductor({ lastTurn: ended, workers: [worker({ overdueAt: iso(30) })] });
    expect(nextWake({ conductor: c, events: [], ownJobs: none, now: at(31) })).toMatchObject({ kind: 'turn', trigger: 'workers' });
  });
});

describe('a turn\'s brief with workers (issue #3177 part 3)', () => {
  it('lists its workers and how to ask for one, with the repositories it allows and its room', () => {
    const c = conductor({ workers: [worker({ endedAt: iso(2), outcome: 'finished', result: 'The check passes now.' }), worker({ jobId: 'w2', title: 'Read the logs' })] });
    const text = conductorBrief({ conductor: c, trigger: 'workers', changes: [], reports: [], at: iso(5) });
    expect(text).toContain('a worker of yours ended');
    expect(text).toContain('Fix the flaky check');
    expect(text).toContain('The check passes now.');
    expect(text).toContain('Read the logs');
    expect(text).toContain(DELEGATE_LINE);
    expect(text).toContain('octo/app');
    expect(text).toMatch(/1 more/);
  });

  it('says nothing of delegation when the conductor delegates nothing', () => {
    expect(conductorBrief({ conductor: conductor({ maxWorkers: 0 }), trigger: 'person', changes: [], reports: [], at: iso(5) })).not.toContain(DELEGATE_LINE);
  });
});
