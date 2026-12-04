// Issue #3217 part 2, through the real daemon, store and saga coordinator, with GitHub a fake on loopback: workflow stages
// done as required child issues (the `child-issue` stage runner). Each child is filed with the connection of the person who
// began the instance, labelled and assigned so Intake lists it as a request card, its stage key as its fan-out key; the
// stage ends when the child's job ends. A manual source stands in for the job source that lists the approved child.
//
// Feature: Workflow stages as required child issues
//   Scenario: a judge-and-verify run whose workers are child issues fans out, waits on each child, and replays without a second child
//     Given octo/site is a job repository and GitHub is connected
//     When a person begins a judge-and-verify instance whose two workers are child issues on octo/site
//     Then two children are filed, each with the hopper label, the account as assignee, and the workflow's note
//     And each is of no trusted origin (FILED_BY_JOB): a person approves it
//     And asked again with the same stage key, and after a restart, no third child is filed
//     And the instance waits until each child's job ends, then the judge's job accepts, and the instance ends accepted
//   Scenario: an abort releases a child no job took: its label comes off, so no job starts of it
import { afterEach, describe, expect, it } from 'vitest';
import { FILED_BY_JOB } from '../../src/domain/intake-origin.ts';
import { ADMIN_ID } from '../../src/domain/types.ts';
import { stageKey, type WorkflowInstanceView } from '../../src/domain/workflows.ts';
import { CHILD_STAGE_RUNNER } from '../../src/workflows/index.ts';
import { startTestApp, tempDbPath, type TestApp } from '../support/app.ts';
import { createFakeGitHub } from '../support/fake-forges.ts';
import { connectGitHub } from '../support/github-account.ts';
import { createManualSource } from '../support/manual-source.ts';
import { waitFor } from '../support/wait.ts';

const apps: TestApp[] = [];
const cleanups: (() => unknown)[] = [];
afterEach(async () => {
  for (const a of apps.splice(0)) await a.stop();
  for (const c of cleanups.splice(0)) await c();
});

const BY = { person: 'admin', via: 'ui' as const };
const source = createManualSource();

async function world() {
  const github = await createFakeGitHub({ clientId: 'gh-client-id' });
  cleanups.push(() => github.close());
  github.tokens.set('test-account-token', 'owner');
  const db = tempDbPath();
  cleanups.push(db.cleanup);
  const boot = async (): Promise<TestApp> => {
    const a = await startTestApp({
      dbPath: db.dbPath, source, seams: { sagaPassMs: 100, workflowCheckMs: 50 },
      env: { HOPPER_GITHUB_URL: github.url, HOPPER_GITHUB_CLIENT_ID: 'gh-client-id', HOPPER_GITHUB_APP_SLUG: 'hopper-test' },
    });
    apps.push(a);
    return a;
  };
  const a = await boot();
  connectGitHub(a, ['octo/site']);
  a.user(ADMIN_ID).store.settings.setWorkflows({ enabled: true, sessionSend: false, sessionWake: false });
  return { a, github, boot };
}

const worker = (name: string) => ({ name, runner: CHILD_STAGE_RUNNER, input: { repo: 'octo/site', title: `Check ${name}`, body: `Check the ${name} part of the site.` } });
const judge = { name: 'judge', runner: 'job', input: { title: 'judge', brief: `${JSON.stringify({ op: 'echo', message: 'HOPPER_VERDICT accept both parts pass' })}\nJudge the workers.`, executor: 'scripted' } };
const definition = { kind: 'judge-verify', name: 'site-check', workers: [worker('pages'), worker('links')], judge, maxRounds: 1 };
const ended = (a: TestApp, id: string): Promise<WorkflowInstanceView> => waitFor(() => {
  const v = a.app.workflows.instance(id);
  return v && ['done', 'compensated', 'failed'].includes(v.state) ? v : undefined;
}, { what: `workflow instance ${id} to end`, timeoutMs: 15_000 });

describe('workflow stages as required child issues (issue #3217 part 2)', () => {
  it('a judge-and-verify run whose workers are child issues fans out, waits on each child, and replays without a second child', async () => {
    const w = await world();
    let a = w.a;
    const s = a.app.workflows.begin({ definition, key: 'admin/site-1', userId: ADMIN_ID, by: BY });
    const children = await waitFor(() => { const c = w.github.issues.filter((i) => i.repo === 'octo/site'); return c.length === 2 ? c : undefined; }, { what: 'two children to be filed' });
    for (const c of children) {
      expect(c).toMatchObject({ labels: ['hopper'], assignees: ['owner'] });
      expect(c.body).toContain('Filed through hopper for workflow `site-check`');
      expect(c.body).toContain('Routed by the hopper: Intake lists it as a request card, and a person approves it before a job takes it.');
      expect(FILED_BY_JOB.test(c.body)).toBe(true);
    }
    expect(children.map((c) => c.title).sort()).toEqual(['Check links', 'Check pages']);

    // Asked again with the same stage key, as a host that filed and stopped before it recorded the step.
    const runner = a.user(ADMIN_ID).workflowStages.find((r) => r.runner === CHILD_STAGE_RUNNER)!;
    const key = stageKey(s.id, 'round-1:workers', 'pages');
    const again = await runner.advance({ instance: { id: s.id, key: s.key, userId: ADMIN_ID, by: BY, createdAt: s.createdAt }, workflow: { name: 'site-check', version: 'x' }, stage: worker('pages'), key, input: worker('pages').input, signal: new AbortController().signal });
    expect(again).toMatchObject({ state: 'running' });
    // After a restart the instance goes on waiting on the same children.
    await a.stop();
    apps.splice(apps.indexOf(a), 1);
    a = await w.boot();
    await new Promise((r) => setTimeout(r, 500));
    expect(w.github.issues.filter((i) => i.repo === 'octo/site')).toHaveLength(2);
    expect(a.app.workflows.instance(s.id)?.state).toBe('running');
    const filed = a.user(ADMIN_ID).store.events.recent(1000, ['workflow.child_filed']);
    expect(filed.map((e) => e.data.key).sort()).toEqual([stageKey(s.id, 'round-1:workers', 'links'), key].sort());

    // A person approves each card; the job source lists it, and its job runs. The instance waits on each.
    const urls = filed.map((e) => String(e.data.url));
    await a.pull({ op: 'echo', message: 'pages pass' }, { key: urls[0]!, url: urls[0]! });
    await new Promise((r) => setTimeout(r, 400));
    expect(a.app.workflows.instance(s.id)?.steps[0]?.state).toBe('pending');
    await a.pull({ op: 'echo', message: 'links pass' }, { key: urls[1]!, url: urls[1]! });

    const v = await ended(a, s.id);
    expect(v).toMatchObject({ state: 'done', outcome: 'accepted', verdicts: [{ round: 1, verdict: 'accept' }] });
    expect(w.github.issues.filter((i) => i.repo === 'octo/site')).toHaveLength(2);
  });

  it('an abort releases a child no job took: its label comes off, so no job starts of it', async () => {
    const w = await world();
    const one = { kind: 'pipeline', name: 'site-fix', stages: [worker('pages')] };
    const s = w.a.app.workflows.begin({ definition: one, key: 'admin/site-2', userId: ADMIN_ID, by: BY });
    const child = await waitFor(() => w.github.issues.find((i) => i.repo === 'octo/site'), { what: 'the child to be filed' });
    await waitFor(() => w.a.user(ADMIN_ID).store.events.recent(100, ['workflow.child_filed'])[0], { what: 'the child to be recorded' });
    expect(w.a.app.workflows.abort(s.id, 'not needed')).toBe(true);
    const v = await ended(w.a, s.id);
    expect(v.state).toBe('compensated');
    await waitFor(() => (child.labels.includes('hopper') ? undefined : true), { what: 'the label to come off' });
    expect(w.a.user(ADMIN_ID).store.events.recent(100, ['workflow.child_released'])).toEqual([expect.objectContaining({ data: expect.objectContaining({ repo: 'octo/site', number: child.number }) })]);
  });
});
