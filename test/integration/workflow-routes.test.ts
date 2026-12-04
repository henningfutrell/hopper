// Issue #3178 part 3, through the real daemon, its HTTP server, store and saga coordinator: a person begins a versioned
// workflow instance through the UI session, reads it back with the version it pinned, lists the ones that have not
// ended, and aborts one. The user's workflow setting is off until an admin turns it on.
//
// Feature: Workflows through the API
//   Scenario: workflows are off on a fresh hopper
//     Then GET /api/workflows says off, with no instance, and a begin is refused with 409
//   Scenario: a person begins a pipeline once workflows are on
//     Given an admin turned workflows on
//     When a person begins a pipeline of two job stages
//     Then the answer pins the workflow version, the instance runs to done, and GET /api/workflows/:id says so
//     And a second begin with the same key answers the same instance, and makes no job twice
//     And workflows.changed and workflow.begun are recorded
//     And GET /api/workflows lists it among the ended instances (part 5)
//   Scenario: a definition that is not one is refused with 400
//   Scenario: a person aborts an instance; the job of its stage is cancelled
import { afterEach, describe, expect, it } from 'vitest';
import { ADMIN_ID } from '../../src/domain/types.ts';
import { checkWorkflowDefinition, stageKey, workflowVersion, type WorkflowInstanceView } from '../../src/domain/workflows.ts';
import { startTestApp, tempDbPath, type TestApp } from '../support/app.ts';
import { waitFor } from '../support/wait.ts';

let t: TestApp | undefined;
let cleanup: (() => void) | undefined;
afterEach(async () => {
  await t?.stop();
  t = undefined;
  cleanup?.();
});

async function boot(): Promise<TestApp> {
  const db = tempDbPath();
  cleanup = db.cleanup;
  t = await startTestApp({ dbPath: db.dbPath, seams: { sagaPassMs: 100, workflowCheckMs: 50 } });
  return t;
}

const stage = (name: string, op: Record<string, unknown>) => ({ name, runner: 'job', input: { title: name, brief: `${JSON.stringify(op)}\nDo the ${name} stage.`, executor: 'scripted' } });
const pipeline = { kind: 'pipeline', name: 'ship', stages: [stage('build', { op: 'echo', message: 'built' }), stage('check', { op: 'echo', message: 'checked' })] };
type List = { settings: { enabled: boolean; sessionSend: boolean; sessionWake: boolean }; instances: WorkflowInstanceView[]; ended: WorkflowInstanceView[] };
const read = async (a: TestApp, id: string): Promise<WorkflowInstanceView> => (await a.api<WorkflowInstanceView>('GET', `/api/workflows/${id}`)).body;
const ended = (a: TestApp, id: string): Promise<WorkflowInstanceView> => waitFor(async () => {
  const v = await read(a, id);
  return ['done', 'compensated', 'failed'].includes(v.state) ? v : undefined;
}, { what: `workflow instance ${id} to end`, timeoutMs: 12_000 });

describe('workflows through the API (issue #3178 part 3)', () => {
  it('are off on a fresh hopper: no instance, and a begin is refused', async () => {
    const a = await boot();
    const token = await a.login();
    expect((await a.api<List>('GET', '/api/workflows')).body).toEqual({ settings: { enabled: false, sessionSend: false, sessionWake: false }, instances: [], ended: [] });
    const begin = await a.ui<{ error: string }>('/ui/api/workflows', { definition: pipeline, key: 'ship-1' }, { token });
    expect(begin.status).toBe(409);
    expect(a.app.workflows.open(ADMIN_ID)).toEqual([]);
  });

  it('begins a pipeline once an admin turned workflows on; it pins its version and runs to done', async () => {
    const a = await boot();
    const token = await a.login();
    expect((await a.ui('/ui/api/workflows/settings', { enabled: true }, { token })).body).toEqual({ enabled: true, sessionSend: false, sessionWake: false });

    const version = workflowVersion(checkWorkflowDefinition(pipeline));
    const begun = await a.ui<WorkflowInstanceView>('/ui/api/workflows', { definition: pipeline, key: 'ship-1', input: { ref: 'main' } }, { token });
    expect(begun.status).toBe(200);
    expect(begun.body).toMatchObject({ key: `${ADMIN_ID}/ship-1`, name: 'ship', kind: 'pipeline', version, userId: ADMIN_ID });

    const v = await ended(a, begun.body.id);
    expect(v).toMatchObject({ state: 'done', version, steps: [{ name: 'stage:build', state: 'done' }, { name: 'stage:check', state: 'done' }] });
    const list = (await a.api<List>('GET', '/api/workflows')).body;
    expect(list.instances).toEqual([]);
    // Part 5: an ended instance is listed apart, newest first, with the version it pinned.
    expect(list.ended).toEqual([expect.objectContaining({ id: begun.body.id, state: 'done', version })]);

    // The same key again answers the same instance; no stage makes a second job.
    const again = await a.ui<WorkflowInstanceView>('/ui/api/workflows', { definition: pipeline, key: 'ship-1' }, { token });
    expect(again.body.id).toBe(begun.body.id);
    expect(a.user(ADMIN_ID).directJobs.list().filter((d) => d.id.startsWith('wf-'))).toHaveLength(2);
    expect(a.user(ADMIN_ID).directJobs.get(stageKey(begun.body.id, 'stage:build', 'build'))?.title).toBe(`build (workflow ship ${version})`);

    expect((await a.events('types=workflows.changed')).map((e) => e.data)).toEqual([expect.objectContaining({ enabled: true })]);
    expect((await a.events('types=workflow.begun')).map((e) => e.data)).toEqual([
      expect.objectContaining({ id: begun.body.id, name: 'ship', kind: 'pipeline', version }),
      expect.objectContaining({ id: begun.body.id, version }),
    ]);
  });

  it('refuses a definition that is not one, and an unknown instance', async () => {
    const a = await boot();
    const token = await a.login();
    await a.ui('/ui/api/workflows/settings', { enabled: true }, { token });
    const bad = await a.ui<{ error: string }>('/ui/api/workflows', { definition: { kind: 'loop', name: 'x' }, key: 'x-1' }, { token });
    expect(bad.status).toBe(400);
    expect(JSON.stringify(bad.body)).toContain('kind must be pipeline or judge-verify');
    expect((await a.api('GET', '/api/workflows/no-such-instance')).status).toBe(404);
  });

  it('aborts an instance: the job of its stage is cancelled, and the instance compensates', async () => {
    const a = await boot();
    const token = await a.login();
    await a.ui('/ui/api/workflows/settings', { enabled: true }, { token });
    const slow = { kind: 'pipeline', name: 'slow', stages: [stage('wait', { op: 'sleep', ms: 60_000 }), stage('after', { op: 'echo' })] };
    const begun = (await a.ui<WorkflowInstanceView>('/ui/api/workflows', { definition: slow, key: 'slow-1' }, { token })).body;
    const key = stageKey(begun.id, 'stage:wait', 'wait');
    await waitFor(() => a.user(ADMIN_ID).directJobs.get(key)?.job, { what: 'the stage\'s job', timeoutMs: 12_000 });
    expect((await a.api<List>('GET', '/api/workflows')).body.instances.map((i) => i.id)).toEqual([begun.id]);

    const aborted = await a.ui<WorkflowInstanceView>(`/ui/api/workflows/${begun.id}/abort`, { reason: 'not needed' }, { token });
    expect(aborted.status).toBe(200);
    const v = await ended(a, begun.id);
    expect(v.state).toBe('compensated');
    await waitFor(() => a.user(ADMIN_ID).directJobs.get(key)?.job?.status === 'cancelled' || undefined, { what: 'the stage\'s job to be cancelled', timeoutMs: 12_000 });
    expect(a.user(ADMIN_ID).directJobs.get(stageKey(begun.id, 'stage:after', 'after'))).toBeUndefined();
    expect((await a.events('types=workflow.aborted')).map((e) => e.data)).toEqual([expect.objectContaining({ id: begun.id, name: 'slow' })]);
    expect((await a.ui(`/ui/api/workflows/${begun.id}/abort`, {}, { token })).status).toBe(409);
  });
});
