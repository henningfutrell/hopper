// Usage alerts (issue #3023, part 7): the rogue prompt rule over the real daemon and the fake herdr, as
// usage-alert-drift.test.ts. A checkpoint of a job whose harness sent bloated prompts, with a context that grew at each
// call, raises one alert per rule — an event on the job's timeline, a row GET /api/usage/alerts lists —; the same calls
// again raise nothing new, and the job runs on. Neither the alert nor its event holds the text of a prompt.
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

const assistant = (id: string, minute: number, usage: Record<string, number>): string => JSON.stringify({
  type: 'assistant', timestamp: `2026-10-21T08:0${minute}:00.000Z`, requestId: `r-${id}`,
  message: { id, model: 'claude-sonnet-5-5', content: [{ type: 'text', text: SECRET_WORDS }], usage },
});
const capture = (lines: string[]): CheckpointCapture => ({
  taken: { branch: 'hopper/shed', base: 'b'.repeat(40), head: 'c'.repeat(40), commits: [], patch: gzipSync(''), session: gzipSync(`${lines.join('\n')}\n`) },
});
// Each call writes 10 tokens and reads more context than the one before; its fresh input is 1,000 or more tokens.
const BLOATED = [1, 2, 3, 4].map((i) => assistant(`m${i}`, i, { input_tokens: 200, cache_creation_input_tokens: 800, cache_read_input_tokens: i * 5_000, output_tokens: 10 }));
const common = { on: true, severity: 'info', scope: { kind: 'all' }, windowMinutes: 60, cooldownMinutes: 60, dailyCap: 20 };
const RULES = [
  { id: 'prompt-bloat', kind: 'prompt', ...common, check: 'bloat', limit: 20, minimum: 2_000 },
  { id: 'prompt-growth', kind: 'prompt', ...common, check: 'growth', limit: 3, minimum: 10_000 },
];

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

async function run(lines: string[], policy?: object[]): Promise<{ a: TestApp; jobId: string }> {
  const herdr = createFakeHerdrClient({ session: 'jh-test', turns: [WORKING, WORKING], repositories: [`${homedir()}/shed`], checkpoint: capture(lines) });
  const a = await boot(herdr);
  const token = await a.login();
  expect((await a.ui('/ui/api/usage-alerts/rules', { rules: RULES }, { token })).status).toBe(200);
  if (policy) expect((await a.ui('/ui/api/routing-policy/org', { rules: policy }, { token })).status).toBe(200);
  const job = await a.pull({}, item);
  await a.waitForStatus(job.id, 'running');
  await waitFor(() => herdr.prompts.length > 0, { what: 'the prompt sent' });
  await a.user().engine.checkpoints.take(job.id);
  await a.user().engine.checkpoints.take(job.id);
  return { a, jobId: job.id };
}

describe('the rogue prompt alerts (issue #3023, part 7)', () => {
  it('raise one alert per rule for a job with bloated prompts and a growing context, once, with no prompt text, and the job runs on', async () => {
    const { a, jobId } = await run(BLOATED);
    const raised = await a.events('types=usage_alert.raised');
    expect(raised.map((e) => (e.data as { rule: string }).rule).sort()).toEqual(['prompt-bloat', 'prompt-growth']);
    expect(raised.every((e) => e.jobId === jobId)).toBe(true);
    expect(raised.find((e) => (e.data as { rule: string }).rule === 'prompt-bloat')!.data).toMatchObject({ kind: 'prompt', check: 'bloat', used: 100, cap: 20, unit: 'ratio' });
    const open = await alerts(a);
    expect(open).toHaveLength(2);
    expect(open.find((x) => x.rule === 'prompt-growth')).toMatchObject({
      jobId, check: 'growth', used: 4, unit: 'calls', text: 'The job\'s context grew at each of its last 4 model calls with no compaction, to 21,000 tokens, in 60 minutes.',
    });
    expect(JSON.stringify([open, raised])).not.toContain('secret blue');
    expect((await a.job(jobId)).status).toBe('running');
  });

  it('raise nothing while the prompts are lean and the context does not grow', async () => {
    const lean = [1, 2, 3, 4].map((i) => assistant(`m${i}`, i, { input_tokens: 100, cache_read_input_tokens: 20_000 - i * 1_000, output_tokens: 500 }));
    const { a } = await run(lean);
    expect(await a.events('types=usage_alert.raised')).toEqual([]);
  });

  it('look at no job whose routing policy turns the rogue prompt rules off (issue #3020 part 8)', async () => {
    const { a, jobId } = await run(BLOATED, [{ name: 'quiet', layer: 'org', guard: { promptRules: false } }]);
    expect((await a.job(jobId)).spec.routingPolicy?.usage).toEqual({ promptRules: false, contentChecks: true });
    expect(await a.events('types=usage_alert.raised')).toEqual([]);
  });
});
