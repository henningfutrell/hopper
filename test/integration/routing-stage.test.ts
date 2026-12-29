// The stage strategy (issue #3020 part 4): with it on, a print-mode job's routine turns run on the efficient model, and a
// turn after repeated tool errors runs on the frontier model; each turn's choice is a `job.turn_routed` event with the
// signal that caused it, and the usage events show the models. A job of an executor that takes a model only at its start
// says per-turn choices are advisory only. Real daemon, the `codex` executor over a stand-in CLI.
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { startTestApp, tempDbPath, type TestApp } from '../support/app.ts';
import { createFakeModelOffers } from '../support/fake-model-offers.ts';
import { useStandInPodman } from '../support/stand-in-podman.ts';

const FAKE = join(import.meta.dirname, '..', 'adapters', 'fake-print-agent.mjs');
const apps: TestApp[] = [];
const cleanups: (() => void)[] = [];
let dir: string;
const ENV = ['FAKE_AGENT_REPLIES', 'FAKE_AGENT_TOOL_ERRORS'] as const;

beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), 'jh-stage-'));
  process.env.FAKE_AGENT_DIR = dir;
  process.env.FAKE_AGENT_KIND = 'codex';
  useStandInPodman(dir);
});
afterAll(() => rmSync(dir, { recursive: true, force: true }));
afterEach(async () => {
  for (const a of apps.splice(0)) await a.stop();
  for (const c of cleanups.splice(0)) c();
  for (const k of ENV) delete process.env[k];
});

async function boot(): Promise<TestApp> {
  mkdirSync(join(homedir(), 'print-work'), { recursive: true });
  const db = tempDbPath();
  cleanups.push(db.cleanup);
  const a = await startTestApp({
    dbPath: db.dbPath,
    plugins: { executors: [{ name: 'test', plugin: 'test' }, { name: 'codex', plugin: 'codex', options: { bin: FAKE, args: [] } }], machines: [{ name: 'local', plugin: 'local', options: { lanes: 1, workTree: '~/print-work' } }] },
    // The machine offers both models the stage strategy picks (issue #3500).
    seams: { levels: [], modelOffers: createFakeModelOffers(['gpt-5.5-mini', 'gpt-5.5']) },
  });
  apps.push(a);
  return a;
}

const STAGE = [{ name: 'stage', layer: 'user', prefer: { strategy: 'stage', efficient: 'gpt-5.5-mini', frontier: 'gpt-5.5' } }];

describe('the stage strategy', () => {
  it('runs routine turns on the efficient model and a turn after repeated tool errors on the frontier model', async () => {
    const a = await boot();
    const token = await a.login();
    expect((await a.ui('/ui/api/routing-policy/user', { rules: STAGE }, { token })).status).toBe(200);
    // Three turns: a routine status note, a status note after two failed commands, then done.
    process.env.FAKE_AGENT_REPLIES = JSON.stringify(['Looked around.', 'Two commands failed.', 'Done.\nHOPPER_DONE']);
    process.env.FAKE_AGENT_TOOL_ERRORS = JSON.stringify([0, 2, 0]);
    const job = await a.pull({}, { executor: 'codex', prompt: 'Paint the shed', env: {} });
    expect(job.spec.routingPolicy?.strategy).toMatchObject({ name: 'stage', side: 'efficient', turn: { applied: true } });
    expect(job.spec.payload.model).toBe('gpt-5.5-mini');
    await a.waitForStatus(job.id, 'finished', 15_000);
    const calls = readFileSync(join(dir, 'agent-calls.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l) as { argv: string[] });
    const modelOf = (argv: string[]) => argv[argv.indexOf('--model') + 1];
    expect(calls.map((c) => modelOf(c.argv))).toEqual(['gpt-5.5-mini', 'gpt-5.5-mini', 'gpt-5.5']);
    const routed = (await a.events('types=job.turn_routed')).filter((e) => e.jobId === job.id).map((e) => e.data);
    expect(routed).toEqual([
      expect.objectContaining({ turn: 2, side: 'efficient', model: 'gpt-5.5-mini', signal: 'routine', signals: expect.objectContaining({ toolErrors: 0 }) }),
      expect.objectContaining({ turn: 3, side: 'frontier', model: 'gpt-5.5', signal: 'tool-errors', signals: expect.objectContaining({ toolErrors: 2 }) }),
    ]);
    const used = a.user().store.usageEvents.list({ jobId: job.id }).map((e) => e.model);
    expect(new Set(used)).toEqual(new Set(['gpt-5.5-mini', 'gpt-5.5']));
  });

  it('records a stage shadow run per turn, and the job keeps its own model (part 9)', async () => {
    const a = await boot();
    const token = await a.login();
    rmSync(join(dir, 'agent-calls.jsonl'), { force: true });
    const rules = [{ name: 'shadow', layer: 'user', prefer: { strategy: 'fixed', shadow: { strategy: 'stage', sample: 1 }, efficient: 'gpt-5.5-mini', frontier: 'gpt-5.5' } }];
    expect((await a.ui('/ui/api/routing-policy/user', { rules }, { token })).status).toBe(200);
    process.env.FAKE_AGENT_REPLIES = JSON.stringify(['Looked around.', 'Two commands failed.', 'Done.\nHOPPER_DONE']);
    process.env.FAKE_AGENT_TOOL_ERRORS = JSON.stringify([0, 2, 0]);
    const job = await a.pull({}, { executor: 'codex', prompt: 'Paint the shed', env: {} });
    expect(job.spec.routingPolicy?.shadow).toMatchObject({ strategy: 'stage', model: 'gpt-5.5-mini', turn: { applied: true } });
    expect(job.spec.payload.model).toBe('gpt-5.5');
    await a.waitForStatus(job.id, 'finished', 15_000);
    const calls = readFileSync(join(dir, 'agent-calls.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l) as { argv: string[] });
    expect(calls.map((c) => c.argv[c.argv.indexOf('--model') + 1])).toEqual(['gpt-5.5', 'gpt-5.5', 'gpt-5.5']);
    const routed = (await a.events('types=job.turn_routed')).filter((e) => e.jobId === job.id).map((e) => e.data);
    expect(routed).toEqual([
      expect.objectContaining({ shadow: true, turn: 2, side: 'efficient', model: 'gpt-5.5-mini', signal: 'routine' }),
      expect.objectContaining({ shadow: true, turn: 3, side: 'frontier', model: 'gpt-5.5', signal: 'tool-errors' }),
    ]);
  });

  it('says per-turn choices are advisory only for a job whose executor takes a model only at its start', async () => {
    const a = await boot();
    const token = await a.login();
    await a.ui('/ui/api/routing-policy/user', { rules: STAGE }, { token });
    const job = await a.pull({ op: 'echo' }, { title: 'Fix a typo', repo: 'owner/a' });
    expect(job.spec.routingPolicy?.strategy).toMatchObject({ name: 'stage', applied: true, turn: { applied: false } });
    expect(job.spec.routingPolicy?.strategy?.turn?.why).toMatch(/^advisory only: executor \S+ takes a model only at a job's start/);
  });
});
