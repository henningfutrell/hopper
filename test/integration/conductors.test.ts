// Issue #3177 part 1: a standing conductor through the real daemon and store; a turn's job runs on the scripted executor,
// whose op echoes the report a test names. A test's minute is 40 ms (`AppSeams.conductorRuns.minuteMs`), so a heartbeat
// of five minutes comes in a fifth of a second.
//
// Feature: Conductors
//   Scenario: a conductor stays parked until a change of a kind it wakes on, then takes one turn and parks again
//     Given no conductor, and a conductor made but not on
//     Then nothing of it runs: no heartbeat, no turn
//     When an admin turns it on, waking on job.finished, with the harness "scripted"
//     Then its heartbeats come quiet, and start no job
//     When a job finishes
//     Then a turn starts on that event: a look-only direct query labelled hopper:conductor, accepted at once, that ends
//     And it asks for the model and effort of the edited conductor:* agent route, whose entry its record keeps (issue #3329)
//     And the turn's end keeps its report, and its trail lists the heartbeat, the start and the end
//     When a person wakes it
//     Then a turn starts on the person's wake
//     When an admin removes it
//     Then it is gone, and no turn starts after
import { gunzipSync } from 'node:zlib';
import { afterEach, describe, expect, it } from 'vitest';
import type { AgentCallDialogue } from '../../src/domain/agent-calls.ts';
import type { Conductor, ConductorView } from '../../src/domain/conductors.ts';
import type { DomainEvent, Job } from '../../src/domain/types.ts';
import { ADMIN_ID, TERMINAL_STATUSES } from '../../src/domain/types.ts';
import { lanes, startTestApp, tempDbPath, type TestApp } from '../support/app.ts';
import { waitFor } from '../support/wait.ts';

let t: TestApp | undefined;
let cleanup: (() => void) | undefined;
afterEach(async () => {
  await t?.stop();
  t = undefined;
  cleanup?.();
});

const REPORT = 'Release readiness: the last job finished; nothing blocks the release.';
/** The scripted op of each turn: echo the report. */
const lead = (): string => JSON.stringify({ op: 'echo', message: REPORT });

async function boot(): Promise<{ a: TestApp; token: string }> {
  const db = tempDbPath();
  cleanup = db.cleanup;
  t = await startTestApp({ dbPath: db.dbPath, plugins: { machines: lanes(2) }, seams: { conductorRuns: { everyMs: 50, minuteMs: 40, lead } } });
  return { a: t, token: await t.login() };
}

const body = (o: Record<string, unknown> = {}) => ({
  name: 'release readiness', role: 'release', goal: 'Keep the next release ready.', enabled: false,
  heartbeatMinutes: 5, wakeGapMinutes: 1, wakeOn: ['job.finished'], wakeOnEvent: true, harness: 'scripted', ...o,
});
const conductorEvents = (a: TestApp, type: string): DomainEvent[] => a.user(ADMIN_ID).store.events.recent(200, [type as DomainEvent['type']]).reverse();
const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

describe('conductors (issue #3177 part 1)', () => {
  it('stays parked until a change it wakes on, takes one turn, and keeps its trail', async () => {
    const { a, token } = await boot();
    expect((await a.api<{ conductors: Conductor[] }>('GET', '/api/conductors')).body.conductors).toEqual([]);

    const made = await a.ui('/ui/api/conductors', body(), { token });
    expect(made.status).toBe(200);
    const id = (made.body as Conductor).id;
    expect(made.body).toMatchObject({ name: 'release readiness', enabled: false, createdBy: expect.any(String) });
    expect((await a.ui('/ui/api/conductors', body(), { token })).status).toBe(409); // one name, one conductor
    await sleep(600);
    expect(conductorEvents(a, 'conductor.heartbeat')).toEqual([]);
    expect(conductorEvents(a, 'conductor.turn_started')).toEqual([]);

    expect((await a.ui(`/ui/api/conductors/${id}`, body({ enabled: true }), { token })).status).toBe(200);
    await waitFor(() => (conductorEvents(a, 'conductor.heartbeat').length >= 2 ? true : undefined), { what: 'two quiet heartbeats' });
    expect(conductorEvents(a, 'conductor.heartbeat')[0]!.data).toMatchObject({ conductorId: id });
    expect(conductorEvents(a, 'conductor.turn_started')).toEqual([]);
    expect(a.user(ADMIN_ID).store.jobs.list({})).toEqual([]);

    // Issue #3329 part 3: the turns' agent route, edited.
    expect((await a.ui('/ui/api/agent-routes', { caller: 'conductor:*', tier: 'strong', agent: { harness: 'claude-code', provider: 'anthropic', model: 'opus', effort: 'high' }, fallback: null }, { token })).status).toBe(200);
    const work: Job = await a.pull({ op: 'echo' }, { key: 'https://github.com/octo/app/issues/1', repo: 'octo/app', number: 1, labels: ['hopper'], body: 'work' });
    await a.waitForStatus(work.id, 'finished');
    const [ended] = await waitFor(() => { const e = conductorEvents(a, 'conductor.turn_ended'); return e.length ? e : undefined; }, { what: 'the first turn\'s end' });
    const [started] = conductorEvents(a, 'conductor.turn_started');
    expect(started).toMatchObject({ data: { conductorId: id, trigger: 'event', event: 'job.finished', changes: 1 } });
    expect(ended).toMatchObject({ jobId: started!.jobId, data: { conductorId: id, outcome: 'finished', report: REPORT } });
    const turn = await a.job(started!.jobId!);
    expect(turn.source).toMatchObject({ source: 'direct', labels: ['direct:query', 'hopper:conductor'] });
    expect((await a.events('types=job.accepted')).find((e) => e.jobId === turn.id)?.data).toEqual({ by: 'conductor' });
    const asked = a.user(ADMIN_ID).store.directJobs.list().find((d) => d.labels.includes('hopper:conductor'))!;
    expect(asked.brief).toContain('Keep the next release ready.');
    expect(asked.routingPolicy).toEqual({ prefer: { frontier: 'opus', efficient: 'opus', effort: 'high' } });
    // Issue #3319: the turn is one supporting agent-call record of its job, completed with its end: the brief and the report.
    const rec = await waitFor(() => a.user(ADMIN_ID).store.agentCalls.list({ jobId: turn.id, subsystem: `conductor:${id}` }).find((r) => r.outcome !== 'started'), { what: 'the turn\'s agent-call record' });
    // Its agent's run is a `job` record of the same job beside it (issue #3319 part 3).
    await waitFor(() => a.user(ADMIN_ID).store.agentCalls.list({ jobId: turn.id, subsystem: 'job', class: 'job' }).find((r) => r.outcome === 'answered'), { what: 'the turn\'s job record' });
    expect(rec).toMatchObject({ class: 'supporting', caller: { subsystem: `conductor:${id}`, actor: { kind: 'hopper' } }, scope: { jobId: turn.id }, outcome: 'answered',
      callee: { requestedModel: 'opus', effort: 'high' }, route: { caller: `conductor:${id}`, tier: 'strong', entry: 'conductor:*', source: 'edited' } });
    const dialogue = JSON.parse(gunzipSync(a.user(ADMIN_ID).store.agentCalls.dialogue(rec.id)!).toString('utf8')) as AgentCallDialogue;
    expect(dialogue.turns[0]!.prompt).toContain('Keep the next release ready.');
    expect(dialogue.turns[0]!.parts).toEqual([{ kind: 'text', text: expect.stringContaining(REPORT) }]);

    const view = (await a.api<ConductorView>('GET', `/api/conductors/${id}`)).body;
    expect(view.conductor).toMatchObject({ id, enabled: true, lastTurn: { jobId: turn.id, trigger: 'event', endedAt: expect.any(String) } });
    const kinds = view.trail.map((e) => e.type);
    expect(kinds).toEqual(expect.arrayContaining(['conductor.saved', 'conductor.heartbeat', 'conductor.turn_started', 'conductor.turn_ended']));
    expect(kinds.indexOf('conductor.turn_ended')).toBeLessThan(kinds.indexOf('conductor.turn_started')); // newest first

    // A person's wake: a turn at once, with no change.
    expect((await a.ui(`/ui/api/conductors/${id}/wake`, {}, { token })).status).toBe(200);
    await waitFor(() => (conductorEvents(a, 'conductor.turn_started').some((e) => e.data.trigger === 'person') ? true : undefined), { what: 'the person\'s turn' });
    expect(conductorEvents(a, 'conductor.wake_asked')[0]!.data).toMatchObject({ conductorId: id });
    await waitFor(() => (conductorEvents(a, 'conductor.turn_ended').length >= 2 ? true : undefined), { what: 'the person\'s turn\'s end' });

    // Every turn's job has ended: nothing of the conductor is at work while it is parked.
    for (const e of conductorEvents(a, 'conductor.turn_started')) expect(TERMINAL_STATUSES).toContain((await a.job(e.jobId!)).status);

    expect((await a.ui(`/ui/api/conductors/${id}/remove`, {}, { token })).status).toBe(200);
    expect((await a.api('GET', `/api/conductors/${id}`)).status).toBe(404);
    expect(conductorEvents(a, 'conductor.removed')[0]!.data).toMatchObject({ conductorId: id, name: 'release readiness' });
    const turns = conductorEvents(a, 'conductor.turn_started').length;
    await sleep(600);
    expect(conductorEvents(a, 'conductor.turn_started')).toHaveLength(turns);
  });

  it('refuses a setting out of range, and a wake of a conductor that is off', async () => {
    const { a, token } = await boot();
    expect((await a.ui('/ui/api/conductors', body({ heartbeatMinutes: 1 }), { token })).status).toBe(400);
    expect((await a.ui('/ui/api/conductors', body({ wakeOn: ['conductor.turn_ended'] }), { token })).status).toBe(400);
    const made = await a.ui('/ui/api/conductors', body(), { token });
    expect((await a.ui(`/ui/api/conductors/${(made.body as Conductor).id}/wake`, {}, { token })).status).toBe(409);
    expect((await a.ui('/ui/api/conductors/nope/wake', {}, { token })).status).toBe(404);
  });
});
