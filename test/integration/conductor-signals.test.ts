// Issue #3177 part 4: a conductor wakes on Signals (issue #3164), through the real daemon and store; a turn's job runs on the
// scripted executor. A test's minute is 40 ms, and the heartbeat is long, so only a Signal or a person wakes it here.
//
// Feature: Signal wakes
//   Scenario: a Signal about an entity the conductor watches wakes it; another does not
//     Given a conductor that is on, that wakes on no event type and watches every incident
//     When a Signal about a service comes
//     Then it stays parked: no turn starts
//     When a Signal about an incident comes
//     Then a turn starts on that Signal, whose brief names the Signal and its summary
//     And the turn's start on the trail names the link
import { afterEach, describe, expect, it } from 'vitest';
import type { Conductor, ConductorView } from '../../src/domain/conductors.ts';
import type { SignalDraft } from '../../src/domain/signals.ts';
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

const lead = (): string => JSON.stringify({ op: 'echo', message: 'The incident is new; a person should look at it.' });
const body = {
  name: 'ops', role: 'ops triage', goal: 'Triage each incident.', enabled: true, heartbeatMinutes: 600, wakeGapMinutes: 1,
  wakeOn: [], wakeOnEvent: true, harness: 'scripted', wakeOnSignals: ['incident:*'],
};
const draft = (key: string, links: SignalDraft['links'], summary: string): SignalDraft => ({
  key, sourceType: 'signed-webhook', source: 'alerts', summary, links, payload: {}, provenance: { author: '' }, trust: 'approved', priority: 50, hot: false, wait: false,
});
const events = (a: TestApp, type: string): DomainEvent[] => a.user(ADMIN_ID).store.events.recent(200, [type as DomainEvent['type']]).reverse();
const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

describe('Signal wakes (issue #3177 part 4)', () => {
  it('a Signal about an entity it watches wakes the conductor; another does not', async () => {
    const db = tempDbPath();
    cleanup = db.cleanup;
    t = await startTestApp({ dbPath: db.dbPath, plugins: { machines: lanes(2) }, seams: { conductorRuns: { everyMs: 50, minuteMs: 40, lead } } });
    const a = t, token = await a.login(), store = a.user(ADMIN_ID).store;

    const made = await a.ui('/ui/api/conductors', body, { token });
    expect(made.status).toBe(200);
    const id = (made.body as Conductor).id;
    expect(made.body).toMatchObject({ wakeOnSignals: ['incident:*'] });
    expect((await a.ui('/ui/api/conductors', { ...body, name: 'wide', wakeOnSignals: ['repo:*'] }, { token })).status).toBe(400);

    await sleep(100);
    store.signals.record(draft('signal-webhook:alerts:1', [{ kind: 'service', ref: 'web' }], 'The web answers slowly.'), 'sig_web', new Date().toISOString());
    await sleep(400);
    expect(events(a, 'conductor.turn_started')).toEqual([]);

    store.signals.record(draft('signal-webhook:alerts:2', [{ kind: 'incident', ref: 'inc-7' }], 'The API answers 500.'), 'sig_inc', new Date().toISOString());
    const turn = await waitFor(() => events(a, 'conductor.turn_started')[0], { what: 'the turn on the Signal' });
    expect(turn.data).toMatchObject({ conductorId: id, trigger: 'signal', event: 'incident:inc-7', changes: 1 });
    const brief = store.directJobs.list().find((d) => store.jobs.getBySourceKey(`direct:${d.id}`)?.id === turn.jobId)!.brief;
    expect(brief).toContain('sig_inc');
    expect(brief).toContain('The API answers 500.');
    expect(brief).not.toContain('sig_web');

    await waitFor(() => events(a, 'conductor.turn_ended')[0], { what: 'the turn\'s end' });
    const view = (await a.api<ConductorView>('GET', `/api/conductors/${id}`)).body;
    expect(view.conductor.lastTurn).toMatchObject({ trigger: 'signal', endedAt: expect.any(String) });
    // One Signal, one turn.
    await sleep(300);
    expect(events(a, 'conductor.turn_started')).toHaveLength(1);
  });
});
