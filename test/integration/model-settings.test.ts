// The model setting (issue #3500): which model each harness's jobs run, picked from what the machines' CLIs offer live.
// Real daemon over the fake herdr, with a double of the live asks: the Claude default is claude-opus-5-5 on a new store,
// a launch passes the chosen model, and a launch whose model the machine no longer offers stops with an error.
import { afterEach, describe, expect, it } from 'vitest';
import { createFakeHerdrClient, type FakeHerdrClient } from '../../src/executors/herdr/index.ts';
import { lanes, startTestApp, tempDbPath, type TestApp } from '../support/app.ts';
import { createFakeModelOffers, type FakeModelOffers } from '../support/fake-model-offers.ts';
import { waitFor } from '../support/wait.ts';

const apps: TestApp[] = [];
let cleanup: (() => void) | undefined;

const DONE = { output: ['● Painted the shed blue.', '  HOPPER_DONE'] };
const EXECUTORS = [{ name: 'test', plugin: 'test' }, { name: 'herdr-claude', plugin: 'herdr-claude', options: { pollMs: 10, idleNudgeMs: 5000, promptSteadyMs: 100 } }];
const item = { executor: 'herdr-claude', prompt: 'Paint the shed', cwd: '/tmp', env: {} };

async function boot(herdr: FakeHerdrClient, modelOffers: FakeModelOffers): Promise<TestApp> {
  const db = tempDbPath();
  cleanup = db.cleanup;
  const a = await startTestApp({ dbPath: db.dbPath, plugins: { executors: EXECUTORS, machines: lanes(1) }, seams: { herdr, levels: [], modelOffers } });
  apps.push(a);
  return a;
}

afterEach(async () => {
  for (const a of apps.splice(0)) await a.stop();
  cleanup?.();
});

const modelArg = (args: readonly string[]): string | undefined => { const i = args.indexOf('--model'); return i < 0 ? undefined : args[i + 1]; };

describe('the model setting', () => {
  it('starts with claude-opus-5-5 as the Claude default, and a launch passes it after it asked the machine', async () => {
    const herdr = createFakeHerdrClient({ session: 'jh-test', turns: [DONE] });
    const offers = createFakeModelOffers();
    const a = await boot(herdr, offers);
    expect((await a.api('GET', '/api/model-settings')).body.settings).toEqual({ 'claude-code': { default: 'claude-opus-5-5' } });
    const job = await a.pull({}, item);
    await a.waitForStatus(job.id, 'finished');
    expect(modelArg(herdr.agentStarts[0]!.args)).toBe('claude-opus-5-5');
    expect(offers.asks.some((x) => x.harness === 'claude-code')).toBe(true);
  });

  it('passes a repository\'s model over the default, and a job\'s own model over both', async () => {
    const herdr = createFakeHerdrClient({ session: 'jh-test', turns: [DONE, DONE] });
    const a = await boot(herdr, createFakeModelOffers());
    const token = await a.login();
    expect((await a.ui('/ui/api/model-settings', { harness: 'claude-code', model: 'sonnet', repo: 'Octo/Shed' }, { token })).status).toBe(200);
    const first = await a.pull({}, { ...item, repo: 'octo/shed' });
    await a.waitForStatus(first.id, 'finished');
    const second = await a.pull({}, { ...item, repo: 'octo/shed', model: 'haiku' });
    await a.waitForStatus(second.id, 'finished');
    expect(herdr.agentStarts.map((s) => modelArg(s.args))).toEqual(['sonnet', 'haiku']);
  });

  it('stops a launch whose model the machine no longer offers, with an error that names the model and the machine', async () => {
    const herdr = createFakeHerdrClient({ session: 'jh-test', turns: [DONE] });
    const offers = createFakeModelOffers();
    offers.set('*', 'claude-code', { models: [{ id: 'claude-opus-5-6' }] });
    const a = await boot(herdr, offers);
    const job = await a.pull({}, item);
    const failed = await a.waitForStatus(job.id, 'failed');
    expect(failed.error).toMatch(/claude-opus-5-5/);
    expect(failed.error).toMatch(/not offered on local/);
    expect(herdr.agentStarts).toEqual([]);
  });

  it('stops a launch whose CLI cannot be asked, and starts no other model', async () => {
    const herdr = createFakeHerdrClient({ session: 'jh-test', turns: [DONE] });
    const offers = createFakeModelOffers();
    offers.set('*', 'claude-code', { problem: 'claude is not on its PATH' });
    const a = await boot(herdr, offers);
    const job = await a.pull({}, item);
    const failed = await a.waitForStatus(job.id, 'failed');
    expect(failed.error).toMatch(/could not be checked on local: its CLI could not be asked/);
    expect(herdr.agentStarts).toEqual([]);
  });

  it('sets a model only when a machine offers it now, and lists what the machines offer live', async () => {
    const offers = createFakeModelOffers();
    offers.set('*', 'codex', { models: [{ id: 'gpt-6.2-sol', name: 'GPT-6.2-Sol' }] });
    const a = await boot(createFakeHerdrClient({ session: 'jh-test', turns: [] }), offers);
    const token = await a.login();
    const refused = await a.ui<{ error: string }>('/ui/api/model-settings', { harness: 'codex', model: 'gpt-made-up' }, { token });
    expect(refused.status).toBe(400);
    expect(JSON.stringify(refused.body)).toMatch(/no machine offers gpt-made-up for codex now: local: gpt-6.2-sol/);
    const set = await a.ui<{ settings: unknown }>('/ui/api/model-settings', { harness: 'codex', model: 'gpt-6.2-sol' }, { token });
    expect(set.status).toBe(200);
    expect(set.body.settings).toEqual({ 'claude-code': { default: 'claude-opus-5-5' }, codex: { default: 'gpt-6.2-sol' } });
    const asksBefore = offers.asks.length;
    const listed = (await a.api('GET', '/api/models?harness=codex')).body;
    expect(listed.offers).toEqual([{ machine: 'local', harness: 'codex', offer: { models: [{ id: 'gpt-6.2-sol', name: 'GPT-6.2-Sol' }] } }]);
    expect(offers.asks.length).toBe(asksBefore + 1);
    const cleared = await a.ui<{ settings: unknown }>('/ui/api/model-settings', { harness: 'codex', model: null }, { token });
    expect(cleared.body.settings).toEqual({ 'claude-code': { default: 'claude-opus-5-5' } });
  });

  it('refuses a viewer\'s change', async () => {
    const a = await boot(createFakeHerdrClient({ session: 'jh-test', turns: [] }), createFakeModelOffers());
    await waitFor(async () => (await a.api('GET', '/api/model-settings')).status === 200, { what: 'the daemon up' });
    expect((await a.api('POST', '/ui/api/model-settings', { harness: 'claude-code', model: 'sonnet' })).status).toBe(403);
  });
});
