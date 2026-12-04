// Issue #3177 part 5: a conductor wakes on wake-on-change monitors (issue #3175), through the real daemon and store; a turn's
// job runs on the scripted executor. The reads of what it watches are a fake at the seam (the user's GitHub connection in a
// hopper). A test's minute is 40 ms, and the heartbeat is long, so only a monitor's change or a person wakes it here.
//
// Feature: monitor wakes
//   Scenario: a meaningful change of a pull request the conductor watches wakes it; the same state does not
//     Given a conductor that is on, that wakes on no event type and watches one pull request and one branch
//     When the hopper reads them again and again with no change, and the branch cannot be read
//     Then it stays parked: no turn starts, and the record says why the branch cannot be read
//     When the pull request's checks pass
//     Then one turn starts on that change, whose brief names the pull request and the change
import { afterEach, describe, expect, it } from 'vitest';
import type { Conductor, ConductorView } from '../../src/domain/conductors.ts';
import type { MonitoredPullRequest } from '../../src/domain/monitors.ts';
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

const lead = (): string => JSON.stringify({ op: 'echo', message: 'The release pull request is green; nothing to do.' });
const body = {
  name: 'release', role: 'release readiness', goal: 'Keep the release green.', enabled: true, heartbeatMinutes: 600, wakeGapMinutes: 1,
  wakeOn: [], wakeOnEvent: true, harness: 'scripted', wakeOnMonitors: ['pr octo/app#12', 'branch octo/app@main'], monitorEveryMinutes: 1,
};
const events = (a: TestApp, type: string): DomainEvent[] => a.user(ADMIN_ID).store.events.recent(200, [type as DomainEvent['type']]).reverse();

describe('monitor wakes (issue #3177 part 5)', () => {
  it('a meaningful change of a pull request it watches wakes the conductor; the same state does not', async () => {
    const db = tempDbPath();
    cleanup = db.cleanup;
    let checks: MonitoredPullRequest['checks'] = 'pending';
    let read = 0;
    const reads = {
      monitoredPullRequest: async (repo: string, number: number): Promise<MonitoredPullRequest> => {
        read += 1;
        return { url: `https://github.com/${repo}/pull/${number}`, state: 'open', draft: false, conflicting: false, checks, headCommittedAt: '2026-12-03T10:00:00.000Z', reviews: [] };
      },
      monitoredBranch: async (): Promise<never> => { throw new Error('the branch cannot be read now'); },
    };
    t = await startTestApp({ dbPath: db.dbPath, plugins: { machines: lanes(2) }, seams: { conductorRuns: { everyMs: 50, minuteMs: 40, lead, reads } } });
    const a = t, token = await a.login(), store = a.user(ADMIN_ID).store;

    const made = await a.ui('/ui/api/conductors', body, { token });
    expect(made.status).toBe(200);
    const id = (made.body as Conductor).id;
    expect(made.body).toMatchObject({ wakeOnMonitors: ['pr octo/app#12', 'branch octo/app@main'], monitorEveryMinutes: 1 });
    expect(events(a, 'conductor.saved')[0]!.data).toMatchObject({ wakeOnMonitors: ['pr octo/app#12', 'branch octo/app@main'], monitorEveryMinutes: 1 });
    expect((await a.ui('/ui/api/conductors', { ...body, name: 'wrong', wakeOnMonitors: ['pr 12'] }, { token })).status).toBe(400);

    // Read again and again, with no change: it stays parked.
    await waitFor(() => (read >= 3 ? read : undefined), { what: 'three reads' });
    expect(events(a, 'conductor.turn_started')).toEqual([]);
    const parked = (await a.api<ConductorView>('GET', `/api/conductors/${id}`)).body.conductor;
    expect(parked.monitorMarks?.['pr octo/app#12']?.fingerprint).toEqual(expect.any(String));
    expect(parked.monitorProblems).toEqual({ 'branch octo/app@main': 'the branch cannot be read now' });

    checks = 'passing';
    const turn = await waitFor(() => events(a, 'conductor.turn_started')[0], { what: 'the turn on the change' });
    expect(turn.data).toMatchObject({ conductorId: id, trigger: 'monitor', event: 'pr octo/app#12', changes: 1 });
    const brief = store.directJobs.list().find((d) => store.jobs.getBySourceKey(`direct:${d.id}`)?.id === turn.jobId)!.brief;
    expect(brief).toContain('https://github.com/octo/app/pull/12 changed: its checks passed');

    await waitFor(() => events(a, 'conductor.turn_ended')[0], { what: 'the turn\'s end' });
    const after = (await a.api<ConductorView>('GET', `/api/conductors/${id}`)).body.conductor;
    expect(after.lastTurn).toMatchObject({ trigger: 'monitor', endedAt: expect.any(String) });
    expect(after.monitorChanges).toBeUndefined();
    // One change, one turn: the same state read again wakes nothing.
    const reads2 = read;
    await waitFor(() => (read >= reads2 + 3 ? read : undefined), { what: 'three more reads' });
    expect(events(a, 'conductor.turn_started')).toHaveLength(1);
  });
});
