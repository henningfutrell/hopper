// Issue #3177 part 2: the conductors in the UI, pure — the form as a person edits it and the setting it sends, where a
// conductor stands in one line, and each entry of its trail in plain words.
import { describe, expect, it } from 'vitest';
import { conductorDraftOf, conductorInputOf, conductorState, NEW_CONDUCTOR, trailText } from '../../ui/src/model/conductors.ts';
import type { Conductor } from '../../src/domain/conductors.ts';

const KNOWN = ['job.finished', 'job.failed', 'conductor.heartbeat'];
const NOW = Date.parse('2026-12-03T12:00:00.000Z');
const C: Conductor = {
  id: 'c1', name: 'release readiness', role: 'release', goal: 'Keep the release green.', enabled: true, heartbeatMinutes: 60,
  wakeOn: ['job.failed'], wakeOnEvent: true, wakeGapMinutes: 5, createdBy: 'alice', createdAt: '2026-12-03T10:00:00.000Z', updatedAt: '2026-12-03T10:00:00.000Z',
};

describe('the conductor form', () => {
  it('starts a new conductor off, with the usual heartbeat and wake gap', () => {
    expect(NEW_CONDUCTOR).toMatchObject({ name: '', enabled: false, heartbeatMinutes: '60', wakeGapMinutes: '5', wakeOnEvent: true, wakeOn: '' });
  });

  it('sends the setting a draft holds, and a conductor read back gives the same draft', () => {
    const d = conductorDraftOf({ ...C, harness: 'claude', model: 'opus' });
    expect(d).toMatchObject({ heartbeatMinutes: '60', wakeOn: 'job.failed', harness: 'claude', model: 'opus' });
    const sent = conductorInputOf({ ...d, wakeOn: 'job.failed, job.finished', name: ' release readiness ' }, KNOWN);
    expect(sent).toEqual({ ok: true, input: { name: 'release readiness', role: 'release', goal: 'Keep the release green.', enabled: true, heartbeatMinutes: 60, wakeOn: ['job.failed', 'job.finished'], wakeOnEvent: true, wakeGapMinutes: 5, harness: 'claude', model: 'opus', maxWorkers: 0, workerRepos: [], workerWaitHours: 24, wakeOnSignals: [], wakeOnMonitors: [], monitorEveryMinutes: 5, memory: true } });
  });

  it('leaves an empty harness and model unset', () => {
    const sent = conductorInputOf(conductorDraftOf(C), KNOWN);
    expect(sent.ok && 'harness' in sent.input).toBe(false);
    expect(sent.ok && 'model' in sent.input).toBe(false);
  });

  it('says what is wrong before it sends', () => {
    const d = conductorDraftOf(C);
    const error = (patch: Partial<typeof d>) => { const r = conductorInputOf({ ...d, ...patch }, KNOWN); return r.ok ? undefined : r.error; };
    expect(error({ name: ' ' })).toBe('A conductor needs a name.');
    expect(error({ role: '' })).toBe('A conductor needs a role.');
    expect(error({ goal: '  ' })).toBe('A conductor needs a goal.');
    expect(error({ heartbeatMinutes: '4' })).toBe('The heartbeat is a whole number of minutes from 5 to 10080.');
    expect(error({ heartbeatMinutes: '1.5' })).toBe('The heartbeat is a whole number of minutes from 5 to 10080.');
    expect(error({ wakeGapMinutes: '0' })).toBe('The wake gap is a whole number of minutes from 1 to 1440.');
    expect(error({ wakeOn: 'job.failed, job.failed' })).toBe('job.failed is named twice.');
    expect(error({ wakeOn: 'job.nothing' })).toBe('job.nothing is no event type.');
    expect(error({ wakeOn: 'conductor.heartbeat' })).toBe('A conductor event wakes no conductor.');
    // Part 3: the delegated workers.
    expect(error({ maxWorkers: '6' })).toBe('Workers at work is a whole number from 0 to 5.');
    expect(error({ workerWaitHours: '0' })).toBe('The wait on a worker is a whole number of hours from 1 to 168.');
    expect(error({ workerRepos: 'octo' })).toBe('octo is no repository (owner/name).');
    expect(error({ workerRepos: 'octo/app, octo/app' })).toBe('octo/app is named twice.');
    // Part 4: the Signal links it watches.
    expect(error({ wakeOnSignals: 'alarm:x' })).toBe('alarm:x is no Signal link (kind:ref or kind:*).');
    expect(error({ wakeOnSignals: 'repo:*' })).toBe('repo:* watches every repository: name one repository.');
    expect(error({ wakeOnSignals: 'service:api, service:API' })).toBe('service:API is named twice.');
    // Part 5: the objects it watches, and how often it reads them.
    expect(error({ wakeOnMonitors: 'pr 12' })).toMatch(/^pr 12 is nothing a conductor watches/);
    expect(error({ wakeOnMonitors: 'pr octo/app#12, PR Octo/App#12' })).toBe('PR Octo/App#12 is named twice.');
    expect(error({ monitorEveryMinutes: '0' })).toBe('It reads what it watches every 1 to 1440 minutes, a whole number.');
  });

  it('sends the objects it watches, and reads them back (part 5)', () => {
    const sent = conductorInputOf({ ...conductorDraftOf(C), wakeOnMonitors: 'pr octo/app#12,  branch   octo/app@main\nissue octo/app#3', monitorEveryMinutes: '10' }, KNOWN);
    expect(sent.ok && sent.input).toMatchObject({ wakeOnMonitors: ['pr octo/app#12', 'branch octo/app@main', 'issue octo/app#3'], monitorEveryMinutes: 10 });
    expect(conductorDraftOf({ ...C, wakeOnMonitors: ['pr octo/app#12'], monitorEveryMinutes: 10 })).toMatchObject({ wakeOnMonitors: 'pr octo/app#12', monitorEveryMinutes: '10' });
  });

  it('sends the Signal links it watches, and reads them back (part 4)', () => {
    const sent = conductorInputOf({ ...conductorDraftOf(C), wakeOnSignals: 'incident:*, service:api' }, KNOWN);
    expect(sent.ok && sent.input).toMatchObject({ wakeOnSignals: ['incident:*', 'service:api'] });
    expect(conductorDraftOf({ ...C, wakeOnSignals: ['incident:*'] })).toMatchObject({ wakeOnSignals: 'incident:*' });
  });

  it('sends the delegated workers, and reads them back (part 3)', () => {
    const sent = conductorInputOf({ ...conductorDraftOf(C), maxWorkers: '2', workerRepos: 'octo/app octo/web', workerWaitHours: '48' }, KNOWN);
    expect(sent.ok && sent.input).toMatchObject({ maxWorkers: 2, workerRepos: ['octo/app', 'octo/web'], workerWaitHours: 48 });
    expect(conductorDraftOf({ ...C, maxWorkers: 2, workerRepos: ['octo/app'], workerWaitHours: 48 })).toMatchObject({ maxWorkers: '2', workerRepos: 'octo/app', workerWaitHours: '48' });
  });
});

describe('where a conductor stands', () => {
  it('is off, parked, at work, or woken', () => {
    expect(conductorState({ ...C, enabled: false }, NOW)).toBe('off');
    expect(conductorState(C, NOW)).toBe('parked · no turn yet');
    expect(conductorState({ ...C, workers: [{ jobId: 'w', title: 'x', turnJobId: 't', startedAt: C.createdAt, waitUntil: C.createdAt }] }, NOW)).toBe('parked · no turn yet · waits on 1 worker');
    const ended = { ...C, lastTurn: { jobId: 'j1', trigger: 'event' as const, startedAt: '2026-12-03T11:00:00.000Z', endedAt: '2026-12-03T11:02:00.000Z' }, lastHeartbeatAt: '2026-12-03T11:50:00.000Z' };
    expect(conductorState(ended, NOW)).toBe('parked · last turn 1h ago, on a change · last quiet heartbeat 10m ago');
    expect(conductorState({ ...ended, lastTurn: { ...ended.lastTurn, endedAt: undefined } }, NOW)).toBe('a turn is at work, on a change, since 1h ago');
    expect(conductorState({ ...C, wakeAsked: { by: 'bob', at: '2026-12-03T11:59:00.000Z' } }, NOW)).toBe('parked · no turn yet · bob woke it: a turn starts at the next check');
    expect(conductorState({ ...C, monitorProblems: { 'pr octo/app#12': 'not connected' } }, NOW)).toBe('parked · no turn yet · cannot read 1 of what it watches');
  });
});

describe('the trail in plain words', () => {
  it('says each kind of entry', () => {
    const at = '2026-12-03T11:00:00.000Z';
    expect(trailText({ type: 'conductor.saved', at, data: { by: 'alice', created: true, enabled: false } })).toBe('alice made it, off');
    expect(trailText({ type: 'conductor.saved', at, data: { by: 'alice', created: false, enabled: true } })).toBe('alice changed it, on');
    expect(trailText({ type: 'conductor.wake_asked', at, data: { by: 'bob' } })).toBe('bob woke it');
    expect(trailText({ type: 'conductor.turn_ended', at, data: { outcome: 'finished', report: 'Red.', delegated: 1, refused: ['no room'] } })).toBe('turn finished: Red. · asked for 1 worker · refused 1 ask: no room');
    expect(trailText({ type: 'conductor.delegated', at, data: { title: 'Fix it', repo: 'octo/app' } })).toBe('delegated a worker: Fix it (octo/app)');
    expect(trailText({ type: 'conductor.worker_ended', at, data: { title: 'Fix it', outcome: 'finished' } })).toBe('worker finished: Fix it');
    expect(trailText({ type: 'conductor.worker_overdue', at, data: { title: 'Fix it' } })).toBe('worker past its wait: Fix it');
    expect(trailText({ type: 'conductor.heartbeat', at, data: {} })).toBe('quiet heartbeat: no change, no turn');
    expect(trailText({ type: 'conductor.turn_started', at, jobId: 'j1', data: { trigger: 'event', event: 'job.failed', changes: 2 } })).toBe('turn started on a change (job.failed), 2 changes');
    expect(trailText({ type: 'conductor.turn_started', at, jobId: 'j1', data: { trigger: 'person', changes: 1 } })).toBe('turn started on a person\'s wake, 1 change');
    expect(trailText({ type: 'conductor.turn_started', at, jobId: 'j1', data: { trigger: 'heartbeat', changes: 3 } })).toBe('turn started on the heartbeat, 3 changes');
    expect(trailText({ type: 'conductor.turn_started', at, jobId: 'j1', data: { trigger: 'signal', event: 'incident:inc-7', changes: 1 } })).toBe('turn started on a Signal (incident:inc-7), 1 change');
    expect(trailText({ type: 'conductor.turn_ended', at, jobId: 'j1', data: { outcome: 'finished', report: 'All green.' } })).toBe('turn finished: All green.');
    expect(trailText({ type: 'conductor.turn_ended', at, jobId: 'j1', data: { outcome: 'failed', error: 'no lane' } })).toBe('turn failed: no lane');
    expect(trailText({ type: 'conductor.removed', at, data: { by: 'alice' } })).toBe('alice removed it');
  });
});
