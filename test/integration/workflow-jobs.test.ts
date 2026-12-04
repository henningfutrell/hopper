// Issue #3178 part 2: workflow stages done as jobs, through the real daemon, store and saga coordinator. The `job` stage
// runner submits each stage as a direct job of the person who began the instance, kept under its stage key; the jobs run
// on the scripted executor.
//
// Feature: Workflow stages as jobs
//   Scenario: a pipeline of two stages done as jobs runs in order
//     Given a pipeline whose stages are jobs
//     When a person begins an instance of it
//     Then the first stage's job runs, then the second's, which reads the first's result
//     And each job's title and brief name the workflow and the version the instance pinned
//     And the instance ends done, with one job for each stage
//   Scenario: judge-and-verify takes the judge's verdict from its job's report
//     When the workers' jobs end and the judge's job ends its report with HOPPER_VERDICT accept
//     Then the instance records that verdict and ends accepted
//   Scenario: a stage whose job fails compensates the instance at once
//     When the first stage's job fails
//     Then the instance compensates with no more tries, and the next stage makes no job
//   Scenario: an instance no person began makes no job
//   Scenario: the end of a stage's job wakes its instance at once (part 5)
//     Given the instance looks at a running stage again only after a minute
//     When the job of the first stage ends
//     Then the next stage starts at once, not a minute later
import { afterEach, describe, expect, it } from 'vitest';
import type { DirectJobView } from '../../src/domain/direct-jobs.ts';
import { ADMIN_ID } from '../../src/domain/types.ts';
import { stageKey, workflowVersion, checkWorkflowDefinition, type WorkflowInstanceView } from '../../src/domain/workflows.ts';
import { startTestApp, tempDbPath, type TestApp } from '../support/app.ts';
import { waitFor } from '../support/wait.ts';

let t: TestApp | undefined;
let cleanup: (() => void) | undefined;
afterEach(async () => {
  await t?.stop();
  t = undefined;
  cleanup?.();
});

async function boot(o: { workflowCheckMs?: number } = {}): Promise<TestApp> {
  const db = tempDbPath();
  cleanup = db.cleanup;
  t = await startTestApp({ dbPath: db.dbPath, seams: { sagaPassMs: 100, workflowCheckMs: o.workflowCheckMs ?? 50 } });
  return t;
}

const BY = { person: 'admin', via: 'ui' as const };
/** A stage done as a job (runner `job`): its brief's first line is the scripted executor's op. */
const stage = (name: string, op: Record<string, unknown>) => ({ name, runner: 'job', input: { title: name, brief: `${JSON.stringify(op)}\nDo the ${name} stage.`, executor: 'scripted' } });
const ended = (a: TestApp, id: string): Promise<WorkflowInstanceView> => waitFor(() => {
  const v = a.app.workflows.instance(id);
  return v && ['done', 'compensated', 'failed'].includes(v.state) ? v : undefined;
}, { what: `workflow instance ${id} to end`, timeoutMs: 12_000 });
const directJob = (a: TestApp, id: string): DirectJobView | undefined => a.user(ADMIN_ID).directJobs.get(id);

describe('workflow stages as jobs (issue #3178 part 2)', () => {
  it('runs a pipeline of two stages done as jobs in order; each job names the workflow and its version', async () => {
    const a = await boot();
    const definition = { kind: 'pipeline', name: 'ship', stages: [stage('build', { op: 'echo', message: 'built b-1' }), stage('check', { op: 'echo', message: 'checked' })] };
    const version = workflowVersion(checkWorkflowDefinition(definition));
    const s = a.app.workflows.begin({ definition, key: 'admin/ship-1', input: { ref: 'main' }, userId: ADMIN_ID, by: BY });

    const v = await ended(a, s.id);
    expect(v).toMatchObject({ name: 'ship', version, state: 'done', steps: [{ name: 'stage:build', state: 'done' }, { name: 'stage:check', state: 'done' }] });
    const build = directJob(a, stageKey(s.id, 'stage:build', 'build'))!, check = directJob(a, stageKey(s.id, 'stage:check', 'check'))!;
    expect(build.title).toBe(`build (workflow ship ${version})`);
    expect(build.submittedBy).toEqual(BY);
    expect(build.brief).toContain(`workflow: ship · version: ${version} · instance: admin/ship-1 · stage: build`);
    expect(build.job).toMatchObject({ status: 'finished' });
    // The second stage reads the first's result, and started only after the first's job ended.
    expect(check.brief).toContain('built b-1');
    expect(check.submittedAt >= build.job!.finishedAt!).toBe(true);
    expect(a.user(ADMIN_ID).directJobs.list().filter((d) => d.id.startsWith('wf-'))).toHaveLength(2);
  });

  it('takes the judge\'s verdict from its job\'s report, and ends accepted', async () => {
    const a = await boot();
    const definition = {
      kind: 'judge-verify', name: 'review', maxRounds: 2,
      workers: [stage('left', { op: 'echo', message: 'left says 4' }), stage('right', { op: 'echo', message: 'right says 4' })],
      judge: stage('judge', { op: 'echo', message: 'Both agree.\nHOPPER_VERDICT accept both workers say 4' }),
    };
    const s = a.app.workflows.begin({ definition, key: 'admin/review-1', userId: ADMIN_ID, by: BY });

    const v = await ended(a, s.id);
    expect(v).toMatchObject({ state: 'done', outcome: 'accepted', verdicts: [{ round: 1, verdict: 'accept', note: 'both workers say 4' }] });
    const judge = directJob(a, stageKey(s.id, 'round-1:judge', 'judge'))!;
    expect(judge.brief).toContain('role: the judge');
    expect(judge.brief).toContain('left says 4');
    // Round 2 never ran: no job of it.
    expect(directJob(a, stageKey(s.id, 'round-2:workers', 'left'))).toBeUndefined();
  });

  it('compensates at once when the job of a stage fails; the next stage makes no job', async () => {
    const a = await boot();
    const definition = { kind: 'pipeline', name: 'broken', stages: [stage('first', { op: 'fail', message: 'it broke' }), stage('second', { op: 'echo' })] };
    const s = a.app.workflows.begin({ definition, key: 'admin/broken-1', userId: ADMIN_ID, by: BY });

    const v = await ended(a, s.id);
    expect(v.state).toBe('compensated');
    expect(v.error).toContain('it broke');
    expect(directJob(a, stageKey(s.id, 'stage:first', 'first'))?.job?.status).toBe('failed');
    expect(directJob(a, stageKey(s.id, 'stage:second', 'second'))).toBeUndefined();
  });

  it('makes no job for an instance no person began', async () => {
    const a = await boot();
    const s = a.app.workflows.begin({ definition: { kind: 'pipeline', name: 'nobody', stages: [stage('only', { op: 'echo' })] }, key: 'admin/nobody-1', userId: ADMIN_ID });

    const v = await ended(a, s.id);
    expect(v.state).toBe('compensated');
    expect(v.error).toContain('no person began the instance');
    expect(directJob(a, stageKey(s.id, 'stage:only', 'only'))).toBeUndefined();
  });

  it('wakes its instance at once when the job of a stage ends (part 5)', async () => {
    // A stage still running is looked at again only after ten minutes: without the wake, the test would time out.
    const a = await boot({ workflowCheckMs: 600_000 });
    const definition = { kind: 'pipeline', name: 'quick', stages: [stage('one', { op: 'echo', message: 'one done' }), stage('two', { op: 'echo', message: 'two done' })] };
    const s = a.app.workflows.begin({ definition, key: 'admin/quick-1', userId: ADMIN_ID, by: BY });

    const v = await ended(a, s.id);
    expect(v).toMatchObject({ state: 'done', steps: [{ name: 'stage:one', state: 'done' }, { name: 'stage:two', state: 'done' }] });
    expect(directJob(a, stageKey(s.id, 'stage:two', 'two'))?.brief).toContain('one done');
  });
});
