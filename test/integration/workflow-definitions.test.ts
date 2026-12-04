// Issue #3178 part 6, through the real daemon, its HTTP server and store: a person saves a named workflow definition,
// each change of it a new workflow version kept beside the ones before, and begins an instance by the definition's name.
// The instance pins the version it began with, so a later save never moves it.
//
// Feature: Saved workflow definitions
//   Scenario: a person saves a definition, changes it, and begins by its name
//     Given an admin turned workflows on
//     When a person saves the pipeline "ship" and then a changed copy of it
//     Then GET /api/workflows/definitions lists "ship" once, at its newest version
//     And GET /api/workflows/definitions/ship lists both versions, newest first
//     And a begin that names "ship" pins the newest version, and one that names the older version pins that one
//     And the same definition saved again is a replay, which makes no new version
//     And workflow.definition_saved is recorded, never with the definition
//   Scenario: a begin names a definition that is not saved, or names both a definition and a saved one
//     Then it is refused with 404 or 400
//   Scenario: a person removes a definition
//     Then its versions are gone, an instance begun from it keeps its pin, and workflow.definition_removed is recorded
import { afterEach, describe, expect, it } from 'vitest';
import { ADMIN_ID } from '../../src/domain/types.ts';
import { checkWorkflowDefinition, workflowVersion, type SavedWorkflowDefinition, type WorkflowInstanceView } from '../../src/domain/workflows.ts';
import { startTestApp, tempDbPath, type TestApp } from '../support/app.ts';

let t: TestApp | undefined;
let cleanup: (() => void) | undefined;
afterEach(async () => {
  await t?.stop();
  t = undefined;
  cleanup?.();
});

async function boot(): Promise<{ a: TestApp; token: string }> {
  const db = tempDbPath();
  cleanup = db.cleanup;
  t = await startTestApp({ dbPath: db.dbPath, seams: { sagaPassMs: 100, workflowCheckMs: 50 } });
  const token = await t.login();
  expect((await t.ui('/ui/api/workflows/settings', { enabled: true }, { token })).status).toBe(200);
  return { a: t, token };
}

// A stage that never gets far: the instance is only read, not run to its end.
const stage = (name: string) => ({ name, runner: 'job', input: { title: name, brief: `${JSON.stringify({ op: 'echo', message: name })}\nDo ${name}.`, executor: 'scripted' } });
const first = { kind: 'pipeline', name: 'ship', stages: [stage('build')] };
const second = { kind: 'pipeline', name: 'ship', stages: [stage('build'), stage('check')] };
type Saved = { saved: SavedWorkflowDefinition; replayed: boolean };

describe('saved workflow definitions (issue #3178 part 6)', () => {
  it('keeps each version of a named definition, and a begin by name pins the newest or the one named', async () => {
    const { a, token } = await boot();
    const v1 = workflowVersion(checkWorkflowDefinition(first)), v2 = workflowVersion(checkWorkflowDefinition(second));

    const s1 = await a.ui<Saved>('/ui/api/workflows/definitions', { definition: first }, { token });
    expect(s1.status).toBe(200);
    expect(s1.body).toMatchObject({ replayed: false, saved: { name: 'ship', kind: 'pipeline', version: v1, definition: first } });
    expect(typeof s1.body.saved.by).toBe('string');
    const s2 = await a.ui<Saved>('/ui/api/workflows/definitions', { definition: second }, { token });
    expect(s2.body).toMatchObject({ replayed: false, saved: { version: v2 } });

    const list = (await a.api<{ definitions: SavedWorkflowDefinition[] }>('GET', '/api/workflows/definitions')).body;
    expect(list.definitions).toEqual([expect.objectContaining({ name: 'ship', version: v2, versions: 2 })]);
    const versions = (await a.api<{ name: string; versions: SavedWorkflowDefinition[] }>('GET', '/api/workflows/definitions/ship')).body;
    expect(versions.versions.map((d) => d.version)).toEqual([v2, v1]);

    // The same definition again (its keys in another order) is a replay: no new version.
    const again = await a.ui<Saved>('/ui/api/workflows/definitions', { definition: { stages: second.stages, name: 'ship', kind: 'pipeline' } }, { token });
    expect(again.body).toMatchObject({ replayed: true, saved: { version: v2 } });
    expect((await a.api<{ versions: SavedWorkflowDefinition[] }>('GET', '/api/workflows/definitions/ship')).body.versions).toHaveLength(2);

    const newest = await a.ui<WorkflowInstanceView>('/ui/api/workflows', { workflow: { name: 'ship' }, key: 'by-name' }, { token });
    expect(newest.status).toBe(200);
    expect(newest.body).toMatchObject({ name: 'ship', version: v2, steps: [{ name: 'stage:build' }, { name: 'stage:check' }] });
    const older = await a.ui<WorkflowInstanceView>('/ui/api/workflows', { workflow: { name: 'ship', version: v1 }, key: 'by-version' }, { token });
    expect(older.body).toMatchObject({ version: v1, steps: [{ name: 'stage:build' }] });

    const saved = (await a.events('types=workflow.definition_saved')).map((e) => e.data);
    expect(saved).toEqual([
      expect.objectContaining({ name: 'ship', kind: 'pipeline', version: v1, replayed: false }),
      expect.objectContaining({ version: v2, replayed: false }),
      expect.objectContaining({ version: v2, replayed: true }),
    ]);
    expect(JSON.stringify(saved)).not.toContain('stages');
  });

  it('refuses a begin of a definition not saved, or of both a definition and a saved one', async () => {
    const { a, token } = await boot();
    expect((await a.ui('/ui/api/workflows', { workflow: { name: 'ship' }, key: 'k1' }, { token })).status).toBe(404);
    await a.ui('/ui/api/workflows/definitions', { definition: first }, { token });
    expect((await a.ui('/ui/api/workflows', { workflow: { name: 'ship', version: '0000000000000000' }, key: 'k2' }, { token })).status).toBe(404);
    expect((await a.ui('/ui/api/workflows', { workflow: { name: 'ship' }, definition: first, key: 'k3' }, { token })).status).toBe(400);
    expect((await a.ui('/ui/api/workflows', { key: 'k4' }, { token })).status).toBe(400);
    expect((await a.ui('/ui/api/workflows/definitions', { definition: { kind: 'pipeline', name: 'ship', stages: [] } }, { token })).status).toBe(400);
    expect(a.app.workflows.open(ADMIN_ID)).toEqual([]);
  });

  it('removes a definition; an instance begun from it keeps its pin', async () => {
    const { a, token } = await boot();
    await a.ui('/ui/api/workflows/definitions', { definition: first }, { token });
    const begun = await a.ui<WorkflowInstanceView>('/ui/api/workflows', { workflow: { name: 'ship' }, key: 'kept' }, { token });

    const removed = await a.ui<{ name: string; versions: number }>('/ui/api/workflows/definitions/ship/remove', {}, { token });
    expect(removed.status).toBe(200);
    expect(removed.body).toEqual({ name: 'ship', versions: 1 });
    expect((await a.api('GET', '/api/workflows/definitions/ship')).status).toBe(404);
    expect((await a.api<{ definitions: unknown[] }>('GET', '/api/workflows/definitions')).body.definitions).toEqual([]);
    expect((await a.ui('/ui/api/workflows/definitions/ship/remove', {}, { token })).status).toBe(404);

    expect((await a.api<WorkflowInstanceView>('GET', `/api/workflows/${begun.body.id}`)).body.version).toBe(begun.body.version);
    expect((await a.events('types=workflow.definition_removed')).map((e) => e.data)).toEqual([expect.objectContaining({ name: 'ship', versions: 1 })]);
  });
});
