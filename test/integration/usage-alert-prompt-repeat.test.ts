// Usage alerts (issue #3023, part 23): the rogue prompt rule's repeated prompt check over the real daemon and the fake
// herdr, as usage-alert-prompt.test.ts. The session log gives the first call after each prompt a prompt hash; a checkpoint
// of a job sent the same prompt again and again raises one alert on the job, once, and the job runs on. Neither the usage
// events, the alert nor its event holds the prompt's text.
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
const SECRET_WORDS = 'the shed is painted with the secret blue';

const assistant = (id: string, minute: number): string => JSON.stringify({
  type: 'assistant', timestamp: `2026-10-21T08:0${minute}:00.000Z`, requestId: `r-${id}`,
  message: { id, model: 'claude-sonnet-5-5', content: [{ type: 'text', text: 'Done' }], usage: { input_tokens: 2_000, output_tokens: 100 } },
});
const user = (minute: number, text: string): string => JSON.stringify({ type: 'user', timestamp: `2026-10-21T08:0${minute}:00.000Z`, message: { role: 'user', content: text } });
const capture = (lines: string[]): CheckpointCapture => ({
  taken: { branch: 'hopper/shed', base: 'b'.repeat(40), head: 'c'.repeat(40), commits: [], patch: gzipSync(''), session: gzipSync(`${lines.join('\n')}\n`) },
});
// The same prompt sent three times, each answered by one call, and one other prompt.
const RESENT = [user(1, SECRET_WORDS), assistant('m1', 1), user(2, SECRET_WORDS), assistant('m2', 2), user(3, 'Paint the fence'), assistant('m3', 3), user(4, SECRET_WORDS), assistant('m4', 4)];
const RULES = [{ id: 'prompt-repeat', kind: 'prompt', on: true, severity: 'info', scope: { kind: 'all' }, check: 'repeat', windowMinutes: 60, limit: 3, minimum: 5_000, cooldownMinutes: 60, dailyCap: 20 }];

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

async function run(lines: string[]): Promise<{ a: TestApp; jobId: string }> {
  const herdr = createFakeHerdrClient({ session: 'jh-test', turns: [WORKING, WORKING], repositories: [`${homedir()}/shed`], checkpoint: capture(lines) });
  const a = await boot(herdr);
  const token = await a.login();
  expect((await a.ui('/ui/api/usage-alerts/rules', { rules: RULES }, { token })).status).toBe(200);
  const job = await a.pull({}, item);
  await a.waitForStatus(job.id, 'running');
  await waitFor(() => herdr.prompts.length > 0, { what: 'the prompt sent' });
  await a.user().engine.checkpoints.take(job.id);
  await a.user().engine.checkpoints.take(job.id);
  return { a, jobId: job.id };
}

describe('the repeated prompt alert (issue #3023, part 23)', () => {
  it('raises one alert for a job sent the same prompt three times, once, with no prompt text, and the job runs on', async () => {
    const { a, jobId } = await run(RESENT);
    const raised = await a.events('types=usage_alert.raised');
    expect(raised).toHaveLength(1);
    expect(raised[0]!.jobId).toBe(jobId);
    expect(raised[0]!.data).toMatchObject({ rule: 'prompt-repeat', kind: 'prompt', check: 'repeat', used: 3, cap: 3, unit: 'calls' });
    expect((await alerts(a))[0]).toMatchObject({ jobId, text: 'The job was sent the same prompt 3 times in 60 minutes, and its answers to it used 6,300 tokens.' });
    const events = a.user().store.usageEvents.list({ jobId });
    expect(events.map((e) => e.promptHash).filter(Boolean)).toHaveLength(4);
    expect(new Set(events.map((e) => e.promptHash)).size).toBe(2);
    expect(JSON.stringify([events, raised, await alerts(a)])).not.toContain('secret blue');
    expect((await a.job(jobId)).status).toBe('running');
  });

  it('raises nothing while each prompt is new', async () => {
    const { a } = await run([user(1, 'Paint the shed'), assistant('m1', 1), user(2, 'Paint the fence'), assistant('m2', 2), user(3, 'Paint the door'), assistant('m3', 3)]);
    expect(await a.events('types=usage_alert.raised')).toEqual([]);
  });
});
