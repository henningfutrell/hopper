// Issue #3177 part 1: a conductor's setting is checked, and the wake decision is pure. A conductor is parked between
// turns; a heartbeat that sees no change records a quiet heartbeat and starts no turn; a change of a kind it wakes on
// starts a turn, no sooner than the wake gap; a person's wake starts one at once; a turn at work holds the next one back.
import { describe, expect, it } from 'vitest';
import { conductorBrief, conductorProblem, DEFAULT_CONDUCTOR, nextWake, type Conductor, type ConductorInput } from '../../src/domain/conductors.ts';

const KNOWN = ['job.finished', 'job.failed', 'job.pull_request_merged', 'conductor.turn_ended'];
const input = (o: Partial<ConductorInput> = {}): ConductorInput => ({ ...DEFAULT_CONDUCTOR, name: 'release readiness', role: 'release', goal: 'Keep the next release ready.', ...o });
const T0 = '2026-12-03T10:00:00.000Z';
const at = (minutes: number): Date => new Date(Date.parse(T0) + minutes * 60_000);
const iso = (minutes: number): string => at(minutes).toISOString();
const conductor = (o: Partial<Conductor> = {}): Conductor => ({
  ...input({ enabled: true, heartbeatMinutes: 60, wakeGapMinutes: 5, wakeOn: ['job.finished'], wakeOnEvent: true }),
  id: 'c1', createdBy: 'Pat', createdAt: T0, updatedAt: T0, enabledAt: T0, ...o,
});
const none = new Set<string>();

describe('a conductor\'s setting (issue #3177)', () => {
  it('is off by default, with a bounded heartbeat', () => {
    expect(DEFAULT_CONDUCTOR).toMatchObject({ enabled: false, heartbeatMinutes: 60, wakeGapMinutes: 5, wakeOn: [], wakeOnEvent: true });
    expect(conductorProblem(input(), KNOWN)).toBeUndefined();
  });

  it('refuses a heartbeat or a wake gap out of range, no goal, an unknown event, and a conductor event', () => {
    expect(conductorProblem(input({ heartbeatMinutes: 4 }), KNOWN)).toMatch(/heartbeat/);
    expect(conductorProblem(input({ heartbeatMinutes: 10_081 }), KNOWN)).toMatch(/heartbeat/);
    expect(conductorProblem(input({ wakeGapMinutes: 0 }), KNOWN)).toMatch(/wake gap/);
    expect(conductorProblem(input({ goal: '  ' }), KNOWN)).toMatch(/goal/);
    expect(conductorProblem(input({ name: ' x' }), KNOWN)).toMatch(/name/);
    expect(conductorProblem(input({ wakeOn: ['job.nothing'] }), KNOWN)).toMatch(/job\.nothing/);
    expect(conductorProblem(input({ wakeOn: ['conductor.turn_ended'] }), KNOWN)).toMatch(/conductor/);
    expect(conductorProblem(input({ wakeOn: ['job.finished', 'job.finished'] }), KNOWN)).toMatch(/twice/);
  });
});

describe('the wake decision (issue #3177)', () => {
  it('stays parked while it is off, and before its heartbeat is due with no change', () => {
    expect(nextWake({ conductor: conductor({ enabled: false }), events: [{ type: 'job.finished', at: iso(1) }], ownJobs: none, now: at(120) })).toBeUndefined();
    expect(nextWake({ conductor: conductor(), events: [], ownJobs: none, now: at(59) })).toBeUndefined();
  });

  it('records a quiet heartbeat, and starts no turn, when no change came; the next is a heartbeat later', () => {
    expect(nextWake({ conductor: conductor(), events: [], ownJobs: none, now: at(60) })).toEqual({ kind: 'quiet' });
    const after = conductor({ lastHeartbeatAt: iso(60) });
    expect(nextWake({ conductor: after, events: [], ownJobs: none, now: at(61) })).toBeUndefined();
    expect(nextWake({ conductor: after, events: [], ownJobs: none, now: at(120) })).toEqual({ kind: 'quiet' });
  });

  it('counts only changes of a kind it wakes on, after it was turned on and after its last turn, not its own turns\' jobs', () => {
    const c = conductor({ enabledAt: iso(10), lastTurn: { jobId: 'turn-1', trigger: 'person', startedAt: iso(20), endedAt: iso(21) } });
    const events = [
      { type: 'job.finished', at: iso(5), jobId: 'a' }, { type: 'job.finished', at: iso(15), jobId: 'b' },
      { type: 'job.failed', at: iso(30), jobId: 'c' }, { type: 'job.finished', at: iso(31), jobId: 'turn-1' },
    ];
    expect(nextWake({ conductor: c, events, ownJobs: new Set(['turn-1']), now: at(40) })).toBeUndefined();
    expect(nextWake({ conductor: c, events, ownJobs: new Set(['turn-1']), now: at(80) })).toEqual({ kind: 'quiet' });
  });

  it('wakes on a change at once, but no sooner than the wake gap after its last turn', () => {
    const c = conductor({ lastTurn: { jobId: 't', trigger: 'event', startedAt: iso(10), endedAt: iso(11) } });
    const events = [{ type: 'job.finished', at: iso(12), jobId: 'x' }];
    expect(nextWake({ conductor: c, events, ownJobs: none, now: at(14) })).toBeUndefined();
    expect(nextWake({ conductor: c, events, ownJobs: none, now: at(15) })).toEqual({ kind: 'turn', trigger: 'event', event: 'job.finished', changes: events });
  });

  it('with wakeOnEvent off, keeps the changes for its heartbeat, which then starts the turn', () => {
    const c = conductor({ wakeOnEvent: false });
    const events = [{ type: 'job.finished', at: iso(12), jobId: 'x' }];
    expect(nextWake({ conductor: c, events, ownJobs: none, now: at(30) })).toBeUndefined();
    expect(nextWake({ conductor: c, events, ownJobs: none, now: at(60) })).toEqual({ kind: 'turn', trigger: 'heartbeat', changes: events });
  });

  it('starts no turn while one is at work, until that one is stale', () => {
    const c = conductor({ lastTurn: { jobId: 't', trigger: 'event', startedAt: iso(10) }, wakeAsked: { by: 'Pat', at: iso(11) } });
    const events = [{ type: 'job.finished', at: iso(12), jobId: 'x' }];
    expect(nextWake({ conductor: c, events, ownJobs: none, now: at(70) })).toBeUndefined();
    expect(nextWake({ conductor: c, events, ownJobs: none, now: at(130) })).toMatchObject({ kind: 'turn', trigger: 'person' });
  });

  it('starts a turn at once on a person\'s wake, within the wake gap and with no change', () => {
    const c = conductor({ lastTurn: { jobId: 't', trigger: 'event', startedAt: iso(10), endedAt: iso(11) }, wakeAsked: { by: 'Pat', at: iso(12) } });
    expect(nextWake({ conductor: c, events: [], ownJobs: none, now: at(12) })).toEqual({ kind: 'turn', trigger: 'person', changes: [] });
    // A wake asked before the last turn started was that turn's.
    expect(nextWake({ conductor: { ...c, wakeAsked: { by: 'Pat', at: iso(9) } }, events: [], ownJobs: none, now: at(12) })).toBeUndefined();
  });

  it('reads a test\'s minute as fewer milliseconds', () => {
    expect(nextWake({ conductor: conductor(), events: [], ownJobs: none, now: new Date(Date.parse(T0) + 60 * 10), minuteMs: 10 })).toEqual({ kind: 'quiet' });
  });
});

describe('a turn\'s brief (issue #3177)', () => {
  it('names the role, the goal, why it woke, the changes and its last reports, and says it only looks', () => {
    const text = conductorBrief({
      conductor: conductor(), trigger: 'event', event: 'job.finished', at: iso(30),
      changes: [{ type: 'job.finished', at: iso(29), jobId: 'x' }], reports: [{ at: iso(1), report: 'All checks green.' }],
    });
    expect(text).toContain('release readiness');
    expect(text).toContain('Keep the next release ready.');
    expect(text).toContain('job.finished');
    expect(text).toContain('All checks green.');
    expect(text).toMatch(/look/);
  });
});
