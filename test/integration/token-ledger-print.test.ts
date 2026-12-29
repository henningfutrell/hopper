// The token ledger (issue #2302, part 6): a print-mode Claude job keeps no agent session the checkpoint reads; each turn's
// JSON result says what it spent (`modelUsage`), and the hopper adds it to the job's ledger, by the turn's session. Real
// daemon, the `claude` executor over a stand-in CLI that answers as claude 2.1 does.
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import type { TokenTotals } from '../../src/domain/token-usage.ts';
import { startTestApp, tempDbPath, type TestApp } from '../support/app.ts';
import { createFakeModelOffers, TEST_MODELS } from '../support/fake-model-offers.ts';
import { useStandInHerdr } from '../support/stand-in-herdr.ts';
import { useStandInPodman } from '../support/stand-in-podman.ts';

const FAKE = join(import.meta.dirname, '..', 'adapters', 'fake-print-agent.mjs');
const apps: TestApp[] = [];
const cleanups: (() => void)[] = [];
let dir: string;

beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), 'jh-print-tokens-'));
  process.env.FAKE_AGENT_DIR = dir;
  process.env.FAKE_AGENT_KIND = 'claude';
  useStandInPodman(dir);
  useStandInHerdr(dir); // omp runs only with herdr (issue #3477)
});
afterAll(() => rmSync(dir, { recursive: true, force: true }));
afterEach(async () => {
  for (const a of apps.splice(0)) await a.stop();
  for (const c of cleanups.splice(0)) c();
  delete process.env.FAKE_AGENT_REPLY;
});

async function boot(): Promise<TestApp> {
  mkdirSync(join(homedir(), 'print-work'), { recursive: true });
  const db = tempDbPath();
  cleanups.push(db.cleanup);
  const a = await startTestApp({
    dbPath: db.dbPath,
    plugins: { executors: [{ name: 'test', plugin: 'test' }, ...(['claude', 'codex', 'omp'] as const).map((p) => ({ name: p, plugin: p, options: { bin: FAKE, args: [] } }))], machines: [{ name: 'local', plugin: 'local', options: { lanes: 1, workTree: '~/print-work' } }] },
    // No escalation level answers the question: a person does. The machine offers the codex and omp models the jobs name
    // (issue #3500).
    seams: { levels: [], modelOffers: createFakeModelOffers([...TEST_MODELS, 'gpt-5.5', 'anthropic/claude-sonnet-4-5']) },
  });
  apps.push(a);
  return a;
}

describe('the token ledger of a print-mode Claude job', () => {
  it('adds each turn\'s use to its session, so a question and its answer count both turns', async () => {
    const a = await boot();
    process.env.FAKE_AGENT_REPLY = 'Which colour?\nHOPPER_QUESTION';
    const job = await a.pull({}, { executor: 'claude', prompt: 'Paint the shed', env: {} });
    await a.waitForStatus(job.id, 'waiting_answer');
    expect(a.user().store.tokenLedger.list({ jobId: job.id })).toMatchObject([{ session: 'claude-session-1', model: 'claude-opus-5-5', machineId: 'local', turns: 2, input: 3, output: 30, cacheRead: 300, cacheWrite: 20 }]);

    process.env.FAKE_AGENT_REPLY = 'Painted it blue.\nHOPPER_DONE';
    const q = await a.waitForQuestion(job.id, () => true);
    expect((await a.ui(`/ui/api/questions/${q.id}/answer`, { answer: 'Blue.' }, { token: await a.login() })).status).toBe(200);
    await a.waitForStatus(job.id, 'finished');
    const tokens = await a.api<{ total: TokenTotals; sessions: number }>('GET', `/api/jobs/${job.id}/tokens`);
    expect(tokens.body).toMatchObject({ sessions: 1, total: { turns: 4, input: 6, output: 60, cacheRead: 600, cacheWrite: 40, costKnown: true } });
    // Each turn is a usage event too (issue #3019), and they sum to the ledger.
    const events = a.user().store.usageEvents.list({ jobId: job.id });
    expect(events.map((e) => [e.harness, e.source, e.model, e.session])).toEqual([['claude-code', 'print', 'claude-opus-5-5', 'claude-session-1'], ['claude-code', 'print', 'claude-opus-5-5', 'claude-session-1']]);
    expect(events.reduce((n, e) => n + e.input, 0)).toBe(6);
  });
});

// Issue #2848 part 3: a print-mode job has no park, so its cost budget goes to the CLI as `--max-budget-usd`; when the CLI
// stops there, the job is paused with its session kept — parked, as the budget parks a job with a pane —, and picked up it
// resumes that session, a cheap one on the strong model.
describe('the budget of a print-mode Claude job', () => {
  it('pauses the job where the CLI stopped at its budget, and resumes its session when a person picks it up', async () => {
    const a = await boot();
    const token = await a.login();
    await a.ui('/ui/api/model-routing', { on: true, executors: ['claude'], cheap: { model: 'sonnet', jobTokens: 0, jobCostUsd: 0.5 }, strong: { model: 'opus', jobTokens: 0, jobCostUsd: 0 } }, { token });
    process.env.FAKE_AGENT_MODE = 'budget';
    try {
      const job = await a.pull({}, { executor: 'claude', prompt: 'Paint the shed', title: 'Fix a typo', env: {} });
      expect(job.spec.modelRoute).toMatchObject({ choice: 'cheap', budget: { jobCostUsd: 0.5 } });
      const parked = await a.waitForStatus(job.id, 'parked', 10_000);
      expect(parked.budgetPaused?.why).toBe('Paused: claude stopped at the job\'s cost budget: Reached maximum budget ($0.5)');
      expect(parked.parked).toMatchObject({ auto: true, keptChat: true });
      process.env.FAKE_AGENT_REPLY = 'Painted it.\nHOPPER_DONE';
      // Its chat is kept: no fresh start to confirm.
      expect((await a.ui(`/ui/api/jobs/${job.id}/requeue`, {}, { token })).status).toBe(200);
      const done = await a.waitForStatus(job.id, 'finished', 10_000);
      expect(done.spec.modelRoute).toMatchObject({ choice: 'strong', rule: 'escalated' });
      const calls = readFileSync(join(dir, 'agent-calls.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l) as { argv: string[] });
      expect(calls.at(-1)!.argv).toEqual(expect.arrayContaining(['--resume', 'claude-session-1', '--model', 'opus']));
      expect(calls.at(-1)!.argv).not.toContain('--max-budget-usd');
    } finally {
      delete process.env.FAKE_AGENT_MODE;
    }
  });
});

// Issue #3019 part 2: the other print-mode CLIs say what each turn spent too, so a codex job and an omp job are metered,
// each as its own harness: its calls are usage events that sum to its ledger rows. No sign-in or API key changes.
describe('the usage events of a codex job and an omp job', () => {
  it.each([
    { kind: 'codex', model: 'gpt-5.5', provider: 'openai', session: 'thread-1', served: ['gpt-5.5'] },
    { kind: 'omp', model: 'anthropic/claude-sonnet-4-5', provider: 'anthropic', session: 'omp-session-1', served: ['claude-sonnet-4-5'] },
  ])('keeps each $kind call as a $kind event, summing to the ledger', async ({ kind, model, provider, session, served }) => {
    const a = await boot();
    process.env.FAKE_AGENT_KIND = kind;
    process.env.FAKE_AGENT_REPLY = 'Painted it.\nHOPPER_DONE';
    try {
      const job = await a.pull({}, { executor: kind, prompt: 'Paint the shed', model, env: {} });
      await a.waitForStatus(job.id, 'finished');
      const rows = a.user().store.tokenLedger.list({ jobId: job.id });
      const events = a.user().store.usageEvents.list({ jobId: job.id });
      expect(rows.map((r) => [r.session, r.model])).toEqual(served.map((m) => [session, m]));
      expect(events.length).toBeGreaterThan(0);
      for (const e of events) expect(e).toMatchObject({ harness: kind, source: 'print', session, provider, requestedModel: model });
      for (const e of events) expect(e).not.toHaveProperty('account');
      const sum = (k: 'input' | 'output' | 'cacheRead' | 'cacheWrite') => events.reduce((n, e) => n + e[k], 0);
      expect(rows.reduce((n, r) => n + r.input + r.output + r.cacheRead + r.cacheWrite, 0)).toBe(sum('input') + sum('output') + sum('cacheRead') + sum('cacheWrite'));
      const usage = await a.api<{ metering: unknown; routing: { served: string[] } }>('GET', `/api/jobs/${job.id}/usage`);
      expect(usage.body).toMatchObject({ metering: { metered: true, harness: kind, sources: ['print'] }, routing: { served } });
    } finally {
      process.env.FAKE_AGENT_KIND = 'claude';
    }
  });
});
