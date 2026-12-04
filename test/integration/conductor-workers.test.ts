// Issue #3177 part 3: a conductor delegates a worker job, waits on it parked, and takes its next turn when the worker ends.
// Through the real daemon and store; every job runs on the scripted executor. The conductor's first turn answers with a
// HOPPER_DELEGATE line whose brief is the worker's scripted op; its later turns answer a plain report.
//
// Feature: Delegated workers
//   Scenario: a conductor's turn asks for a worker, and the worker's end wakes it
//     Given a conductor that is on, may have one worker at work, on octo/app
//     When a person wakes it, and its turn asks for one worker
//     Then the worker is an ordinary direct job, labelled hopper:conductor-worker, that the conductor did not accept
//     And its trust stamp is a job's, its parent the turn's job, at no higher level than the turn's
//     And the conductor is parked, with the worker on its record
//     When the worker is accepted and finishes
//     Then the conductor records the worker's end, and takes a turn on it, whose brief has the worker's result
//     And the turn's trail lists the delegation, the worker's end and the turn
import { afterEach, describe, expect, it } from 'vitest';
import { DELEGATE_LINE, type Conductor, type ConductorView } from '../../src/domain/conductors.ts';
import type { DomainEvent } from '../../src/domain/types.ts';
import { ADMIN_ID } from '../../src/domain/types.ts';
import { lanes, startTestApp, tempDbPath, type TestApp } from '../support/app.ts';
import { waitFor } from '../support/wait.ts';

let t: TestApp | undefined;
let cleanup: (() => void) | undefined;
afterEach(async () => {
  await t?.stop();
  t = undefined;
  cleanup?.();
});

const WORKER_OP = JSON.stringify({ op: 'echo', message: 'The flaky check passes now.' });
const ASK = `${DELEGATE_LINE} ${JSON.stringify({ title: 'Fix the flaky check', brief: WORKER_OP, repo: 'octo/app' })}`;
/** The first turn asks for a worker; every later turn reports only. */
const lead = (c: Conductor): string => JSON.stringify({ op: 'echo', message: c.lastTurn ? 'The worker fixed it. Nothing else to do.' : `The check is flaky.\n${ASK}` });

const body = {
  name: 'ops', role: 'ops triage', goal: 'Keep the checks green.', enabled: true, heartbeatMinutes: 600, wakeGapMinutes: 1,
  wakeOn: [], wakeOnEvent: true, harness: 'scripted', maxWorkers: 1, workerRepos: ['octo/app'], workerWaitHours: 24,
};
const events = (a: TestApp, type: string): DomainEvent[] => a.user(ADMIN_ID).store.events.recent(200, [type as DomainEvent['type']]).reverse();

describe('delegated workers (issue #3177 part 3)', () => {
  it('a turn delegates a worker job, and the worker\'s end wakes the conductor', async () => {
    const db = tempDbPath();
    cleanup = db.cleanup;
    t = await startTestApp({ dbPath: db.dbPath, plugins: { machines: lanes(2) }, seams: { conductorRuns: { everyMs: 50, minuteMs: 40, lead } } });
    const a = t, token = await a.login(), store = a.user(ADMIN_ID).store;

    const made = await a.ui('/ui/api/conductors', body, { token });
    expect(made.status).toBe(200);
    const id = (made.body as Conductor).id;
    expect(made.body).toMatchObject({ maxWorkers: 1, workerRepos: ['octo/app'], workerWaitHours: 24 });
    expect((await a.ui(`/ui/api/conductors/${id}/wake`, {}, { token })).status).toBe(200);

    const [delegated] = await waitFor(() => { const e = events(a, 'conductor.delegated'); return e.length ? e : undefined; }, { what: 'the delegation' });
    const [turn] = events(a, 'conductor.turn_started');
    expect(delegated!.data).toMatchObject({ conductorId: id, title: 'Fix the flaky check', repo: 'octo/app', turnJobId: turn!.jobId });
    expect(events(a, 'conductor.turn_ended')[0]!.data).toMatchObject({ outcome: 'finished', report: 'The check is flaky.', delegated: 1 });

    const workerId = delegated!.jobId!;
    const worker = store.jobs.get(workerId)!;
    expect(worker.source).toMatchObject({ source: 'direct', labels: ['hopper:conductor-worker'] });
    expect(worker.stamp).toMatchObject({ by: 'job', reasons: expect.arrayContaining([`parent:${turn!.jobId}`]) });
    expect(store.jobs.trustLevel(worker)).toBe(store.jobs.trustLevel(store.jobs.get(turn!.jobId!)!));
    // The conductor did not accept its worker: it passes the queue gate as any job does.
    expect((await a.events('types=job.accepted')).filter((e) => e.jobId === workerId && e.data.by === 'conductor')).toEqual([]);
    // While the worker is at work, the conductor is parked with the worker on its record (a scripted worker can end at once).
    const parked = (await a.api<ConductorView>('GET', `/api/conductors/${id}`)).body.conductor;
    if (!events(a, 'conductor.worker_ended').length) {
      expect(parked.workers).toEqual([expect.objectContaining({ jobId: workerId, title: 'Fix the flaky check', turnJobId: turn!.jobId })]);
      expect(parked.lastTurn?.endedAt).toBeDefined();
    }

    if (store.jobs.get(workerId)!.accepted === false) expect((await a.ui('/ui/api/queue/accept-presort', {}, { token })).status).toBe(200);
    await a.waitForStatus(workerId, 'finished');

    const [ended] = await waitFor(() => { const e = events(a, 'conductor.worker_ended'); return e.length ? e : undefined; }, { what: 'the worker\'s end' });
    expect(ended).toMatchObject({ jobId: workerId, data: { conductorId: id, outcome: 'finished' } });
    const second = await waitFor(() => events(a, 'conductor.turn_started').find((e) => e.data.trigger === 'workers'), { what: 'the turn on the worker' });
    const brief = store.directJobs.list().find((d) => store.jobs.getBySourceKey(`direct:${d.id}`)?.id === second.jobId)!.brief;
    expect(brief).toContain('The flaky check passes now.');
    await waitFor(() => (events(a, 'conductor.turn_ended').length >= 2 ? true : undefined), { what: 'the second turn\'s end' });

    const view = (await a.api<ConductorView>('GET', `/api/conductors/${id}`)).body;
    expect(view.conductor.workers ?? []).toEqual([]);
    expect(view.trail.map((e) => e.type)).toEqual(expect.arrayContaining(['conductor.delegated', 'conductor.worker_ended']));
    // One worker only: the second turn asked for none.
    expect(events(a, 'conductor.delegated')).toHaveLength(1);
  });
});
