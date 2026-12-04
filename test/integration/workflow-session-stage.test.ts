// Issue #3217, through the real daemon, store and saga coordinator: a workflow stage whose work is one session message
// (the `session-send` stage runner). The hopper sends it itself, as the person who began the instance, with the stage key
// as the message's key, so a replay — a try again, another host, a restart — sends nothing twice.
//
// Feature: A stage that sends a session message
//   Scenario: a pipeline stage sends its message once, also when the stage is asked again and after a restart
//     Given session_send is on, and a job runs
//     When a person begins a pipeline whose first stage sends that job a message, and its second stage is a job
//     And the stage is asked again with the same stage key, as after a restart
//     Then the job holds one message, keyed by the stage key, from that person
//     And the second stage reads the first's result, and the instance ends done
//     And after a restart the job still holds one message
//   Scenario: a refused send fails the stage for good: the instance compensates, and the next stage makes no job
import { afterEach, describe, expect, it } from 'vitest';
import type { DirectJobView } from '../../src/domain/direct-jobs.ts';
import { ADMIN_ID, type JobNote } from '../../src/domain/types.ts';
import { stageKey, type WorkflowInstanceView } from '../../src/domain/workflows.ts';
import { SESSION_STAGE_RUNNER } from '../../src/workflows/index.ts';
import { startTestApp, tempDbPath, type TestApp } from '../support/app.ts';
import { createManualSource } from '../support/manual-source.ts';
import { waitFor } from '../support/wait.ts';

const apps: TestApp[] = [];
let cleanup: (() => void) | undefined;
afterEach(async () => {
  for (const a of apps.splice(0)) await a.stop();
  cleanup?.();
  cleanup = undefined;
});

const source = createManualSource();
async function boot(dbPath: string): Promise<TestApp> {
  const a = await startTestApp({ dbPath, source, seams: { sagaPassMs: 100, workflowCheckMs: 50 } });
  apps.push(a);
  return a;
}

const BY = { person: 'admin', via: 'ui' as const };
const MESSAGE = 'The release notes are ready for review.';
const ended = (a: TestApp, id: string): Promise<WorkflowInstanceView> => waitFor(() => {
  const v = a.app.workflows.instance(id);
  return v && ['done', 'compensated', 'failed'].includes(v.state) ? v : undefined;
}, { what: `workflow instance ${id} to end`, timeoutMs: 12_000 });
const notesOf = (a: TestApp, jobId: string): JobNote[] => a.user(ADMIN_ID).store.jobs.get(jobId)?.notes ?? [];
const directJob = (a: TestApp, id: string): DirectJobView | undefined => a.user(ADMIN_ID).directJobs.get(id);
const definition = (stages: unknown[]) => ({ kind: 'pipeline', name: 'tell', stages });
const jobStage = { name: 'after', runner: 'job', input: { title: 'after', brief: `${JSON.stringify({ op: 'echo', message: 'after done' })}\nRead the message stage's result.`, executor: 'scripted' } };

describe('a workflow stage that sends a session message (issue #3217)', () => {
  it('sends its message once per instance: asked again, and after a restart, it sends nothing twice', async () => {
    const db = tempDbPath();
    cleanup = db.cleanup;
    const a = await boot(db.dbPath);
    a.user(ADMIN_ID).store.settings.setWorkflows({ enabled: true, sessionSend: true, sessionWake: false });
    const target = await a.pull({ op: 'sleep', ms: 60_000 });
    await a.waitForStatus(target.id, 'running', 8000);

    const s = a.app.workflows.begin({ definition: definition([{ name: 'tell', runner: SESSION_STAGE_RUNNER, input: { text: MESSAGE } }, jobStage]), key: 'admin/tell-1', input: { to: target.id }, userId: ADMIN_ID, by: BY });
    const key = stageKey(s.id, 'stage:tell', 'tell');
    // The stage asked again with the same stage key, as a host that sent and stopped before it recorded the step: the
    // saga's own ask, before or after this one, appends nothing more.
    const runner = a.user(ADMIN_ID).workflowStages.find((r) => r.runner === SESSION_STAGE_RUNNER)!;
    const again = await runner.advance({ instance: { id: s.id, key: s.key, userId: ADMIN_ID, by: BY }, workflow: { name: 'tell', version: 'x' }, stage: { name: 'tell', runner: SESSION_STAGE_RUNNER }, key, input: { to: target.id, text: MESSAGE }, signal: new AbortController().signal });
    expect(again).toMatchObject({ state: 'ended', result: { to: target.id, generation: 1 } });

    const v = await ended(a, s.id);
    expect(v).toMatchObject({ state: 'done', steps: [{ name: 'stage:tell', state: 'done' }, { name: 'stage:after', state: 'done' }] });
    expect(notesOf(a, target.id)).toEqual([expect.objectContaining({ key, text: MESSAGE, by: 'admin', via: 'ui', state: 'queued' })]);
    // The next stage reads what the send said.
    expect(directJob(a, stageKey(s.id, 'stage:after', 'after'))?.brief).toContain(notesOf(a, target.id)[0]!.id);

    await a.stop();
    apps.splice(apps.indexOf(a), 1);
    const b = await boot(db.dbPath);
    expect(b.app.workflows.instance(s.id)?.state).toBe('done');
    expect(notesOf(b, target.id).filter((n) => n.key === key)).toHaveLength(1);
  });

  it('fails the stage for good when the send is refused: the instance compensates, and the next stage makes no job', async () => {
    const db = tempDbPath();
    cleanup = db.cleanup;
    const a = await boot(db.dbPath);
    // session_send stays off: every send is refused.
    const s = a.app.workflows.begin({ definition: definition([{ name: 'tell', runner: SESSION_STAGE_RUNNER, input: { text: MESSAGE, to: 'no-such-job' } }, jobStage]), key: 'admin/tell-2', userId: ADMIN_ID, by: BY });

    const v = await ended(a, s.id);
    expect(v.state).toBe('compensated');
    expect(v.error).toMatch(/session_send is off/);
    expect(directJob(a, stageKey(s.id, 'stage:after', 'after'))).toBeUndefined();
  });
});
