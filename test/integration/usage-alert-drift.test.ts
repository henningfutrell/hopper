// Usage alerts (issue #3023, part 6): the model drift rule over the real daemon and the fake herdr, as
// usage-alerts.test.ts. With the default rules, a checkpoint of a job whose harness ran a model the routing policy does
// not allow, and models other than the one the job asked for raises one alert per rule and model —
// an event on the job's timeline, a row GET /api/usage/alerts lists —; the same calls again raise nothing new, and the
// job runs on.
import { homedir } from 'node:os';
import { gzipSync } from 'node:zlib';
import { afterEach, describe, expect, it } from 'vitest';
import type { CheckpointCapture } from '../../src/domain/types.ts';
import type { UsageAlert } from '../../src/domain/usage-alerts.ts';
import { createFakeHerdrClient, type FakeHerdrClient } from '../../src/executors/herdr/index.ts';
import { startTestApp, tempDbPath, type TestApp } from '../support/app.ts';
import { waitFor } from '../support/wait.ts';

const apps: TestApp[] = [];
const cleanups: (() => void)[] = [];

const WORKING = { steps: ['● Sanding'], output: [], end: 'working' as const };
const EXECUTORS = [{ name: 'test', plugin: 'test' }, { name: 'herdr-claude', plugin: 'herdr-claude', options: { pollMs: 10, idleNudgeMs: 5000, promptSteadyMs: 100 } }];
const item = { executor: 'herdr-claude', prompt: 'Paint the shed', env: {} };

const assistant = (id: string, model: string, minute: number): string => JSON.stringify({
  type: 'assistant', timestamp: `2026-10-21T08:0${minute}:00.000Z`, requestId: `r-${id}`,
  message: { id, model, content: [{ type: 'text', text: 'x' }], usage: { input_tokens: 10, output_tokens: 10 } },
});
const capture = (lines: string[]): CheckpointCapture => ({
  taken: { branch: 'hopper/shed', base: 'b'.repeat(40), head: 'c'.repeat(40), commits: [], patch: gzipSync(''), session: gzipSync(`${lines.join('\n')}\n`) },
});
// The policy allows the sonnet models and the alias the job asks for; the harness ran opus and another model too.
const CALLS = [assistant('m1', 'claude-sonnet-5-5', 0), assistant('m2', 'claude-opus-5-5', 1), assistant('m3', 'claude-mystery-9', 2), assistant('m4', 'claude-mystery-9', 3)];

async function boot(herdr: FakeHerdrClient): Promise<TestApp> {
  const db = tempDbPath();
  cleanups.push(db.cleanup);
  const a = await startTestApp({ dbPath: db.dbPath, plugins: { executors: EXECUTORS, machines: [{ name: 'local', plugin: 'local', options: { lanes: 1, workTree: '~/shed' } }] }, seams: { herdr } });
  apps.push(a);
  return a;
}

afterEach(async () => {
  for (const a of apps.splice(0)) await a.stop();
  for (const c of cleanups.splice(0)) c();
});

const alerts = async (a: TestApp): Promise<UsageAlert[]> => ((await a.api('GET', '/api/usage/alerts')).body as { alerts: UsageAlert[] }).alerts;

describe('the model drift alerts (issue #3023, part 6)', () => {
  it('raise one alert per rule and model the job drifted to, once, and the job runs on', async () => {
    const herdr = createFakeHerdrClient({ session: 'jh-test', turns: [WORKING, WORKING], repositories: [`${homedir()}/shed`], checkpoint: capture(CALLS) });
    const a = await boot(herdr);
    const token = await a.login();
    expect((await a.ui('/ui/api/routing-policy/org', { rules: [{ name: 'sonnet-only', layer: 'org', guard: { models: ['sonnet', 'claude-sonnet-*'] } }] }, { token })).status).toBe(200);
    const job = await a.pull({}, item);
    await a.waitForStatus(job.id, 'running');
    await waitFor(() => herdr.prompts.length > 0, { what: 'the prompt sent' });
    await a.user().engine.checkpoints.take(job.id);
    await a.user().engine.checkpoints.take(job.id);

    const raised = await a.events('types=usage_alert.raised');
    const seen = raised.map((e) => `${(e.data as { rule: string }).rule} ${(e.data as { model: string }).model}`).sort();
    expect(seen).toEqual([
      'drift-policy claude-mystery-9', 'drift-policy claude-opus-5-5',
      'drift-served claude-mystery-9', 'drift-served claude-opus-5-5',
    ]);
    expect(raised.every((e) => e.jobId === job.id)).toBe(true);
    expect(raised.find((e) => (e.data as { rule: string; model: string }).rule === 'drift-served' && (e.data as { model: string }).model === 'claude-mystery-9')!.data)
      .toMatchObject({ kind: 'drift', check: 'served', severity: 'info', model: 'claude-mystery-9', used: 2, unit: 'calls' });
    const open = await alerts(a);
    expect(open).toHaveLength(4);
    expect(open.find((x) => x.rule === 'drift-policy' && x.model === 'claude-opus-5-5')).toMatchObject({
      jobId: job.id, text: 'The job ran model claude-opus-5-5, which its routing policy does not allow: 1 model call in 60 minutes.',
    });
    expect((await a.job(job.id)).status).toBe('running');
  });

  it('raise nothing while every model is allowed and the one asked for', async () => {
    const herdr = createFakeHerdrClient({ session: 'jh-test', turns: [WORKING, WORKING], repositories: [`${homedir()}/shed`], checkpoint: capture(CALLS.slice(0, 2)) });
    const a = await boot(herdr);
    const job = await a.pull({}, item);
    await a.waitForStatus(job.id, 'running');
    await waitFor(() => herdr.prompts.length > 0, { what: 'the prompt sent' });
    await a.user().engine.checkpoints.take(job.id);
    expect(await a.events('types=usage_alert.raised')).toEqual([]);
  });
});
