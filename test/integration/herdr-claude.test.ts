// A herdr-claude job pulled from a source end to end, with the scriptable fake herdr at the
// executor's HerdrClient seam: question → opus answer typed into the pane → finished → pane closed.
import { homedir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { SourceItem } from '../../src/domain/ports.ts';
import { STATUS_NOTE_NUDGE, createFakeHerdrClient, type FakeHerdrClient } from '../../src/executors/herdr/index.ts';
import { startTestApp, tempDbPath, type TestApp } from '../support/app.ts';
import { waitFor } from '../support/wait.ts';

let t: TestApp | undefined;
let cleanup: (() => void) | undefined;

const ASK = { output: ['● Which colour should the shed be?', '  HOPPER_QUESTION'] };
const DONE = { steps: ['● Painting'], output: ['● Painted the shed.', '  HOPPER_DONE'] };
const EXECUTORS = [{ name: 'test', plugin: 'test' }, { name: 'herdr-claude', plugin: 'herdr-claude', options: { pollMs: 10, idleNudgeMs: 5000, promptSteadyMs: 100 } }];

async function start(herdr: FakeHerdrClient, env: Record<string, string> = {}): Promise<TestApp> {
  const db = tempDbPath();
  cleanup = db.cleanup;
  t = await startTestApp({ dbPath: db.dbPath, env, plugins: { executors: EXECUTORS }, seams: { herdr } });
  return t;
}

/** As `start`, with a short idleNudgeMs so a status note is nudged quickly. */
async function startNudging(herdr: FakeHerdrClient): Promise<TestApp> {
  const db = tempDbPath();
  cleanup = db.cleanup;
  const executors = [EXECUTORS[0]!, { ...EXECUTORS[1]!, options: { pollMs: 10, idleNudgeMs: 50, promptSteadyMs: 100 } }];
  t = await startTestApp({ dbPath: db.dbPath, plugins: { executors }, seams: { herdr } });
  return t;
}

afterEach(async () => {
  await t?.stop();
  t = undefined;
  cleanup?.();
});

const item = (over: Partial<SourceItem> = {}) => ({ executor: 'herdr-claude', prompt: 'Paint the shed', env: { HOPPER_REPO: 'o/r' }, ...over });

describe('herdr-claude job through the daemon', () => {
  it('asks, gets the opus answer typed into its pane, finishes, and its pane is closed', async () => {
    const herdr = createFakeHerdrClient({ session: 'jh-test', turns: [ASK, DONE] });
    const a = await start(herdr);
    const job = await a.pull({}, item());
    const done = await a.waitForStatus(job.id, 'finished', 8000);
    const [q] = await a.questionsOf(job.id);
    expect(q).toMatchObject({ status: 'answered', answeredBy: 'opus', detectedBy: 'marker' });
    expect(herdr.prompts.map((p) => p.text)).toEqual([expect.stringContaining('Paint the shed'), 'fake opus answer']);
    expect(done.result).toMatchObject({ summary: expect.stringContaining('Painted the shed.') });
    // Its machine's work tree: this machine names none, so the jobs directory (issue #361).
    expect(done.workTree).toMatch(/\/hopper-jobs$/);
    const paneId = (done.executorState as { paneId: string }).paneId;
    await waitFor(() => herdr.closed.includes(paneId));
  });

  // Issue #3490: Claude's trust dialog for a repository is answered only while it is one of the user's job repositories.
  it.each([[['Acme/Widget'], 'finished'], [[], 'waiting_answer']] as const)('the trust dialog of a checkout of acme/widget, job repositories %j: %s', async (repositories, status) => {
    const tree = join(homedir(), 'hopper-jobs');
    const herdr = createFakeHerdrClient({ session: 'jh-test', repositories: [tree], origins: { [tree]: 'acme/widget' }, trustDialogFor: tree, trustDialogFrom: null, turns: [DONE] });
    const a = await start(herdr);
    a.user().store.settings.setJobRepositories('github', [...repositories]);
    const job = await a.pull({}, item());
    await a.waitForStatus(job.id, status, 15000);
    expect(herdr.keys.filter((k) => k.keys.includes('down'))).toHaveLength(repositories.length);
  });

  // Issue #533: on a machine whose home has no Claude config (a fresh container), the default instance (unattended)
  // seeds it, and the job runs with no key pressed: no first-run screen, no trust dialog.
  it('a fresh home: Claude\'s config is seeded and the job runs with no key pressed', async () => {
    const herdr = createFakeHerdrClient({ session: 'jh-test', claudeConfig: 'absent', trustDialogFor: '/x', turns: [DONE] });
    const a = await start(herdr);
    const job = await a.pull({}, item());
    await a.waitForStatus(job.id, 'finished', 15000);
    expect(herdr.seeds).toHaveLength(1);
    expect(herdr.keys.filter((k) => !k.keys.includes('ctrl+c') && !k.keys.includes('esc'))).toEqual([]);
    const tab = herdr.calls.find((c) => c.method === 'createTab')!.args[0] as { env: Record<string, string> };
    expect(tab.env.DISABLE_AUTOUPDATER).toBe('1');
  });

  // Issue #163: a status note is progress, not a question.
  it('a turn that ends in a status note opens no question and sends no question webhook: the job is nudged and finishes', async () => {
    const note = { output: ['● The tests run in the background; I will report when they finish.'] };
    const herdr = createFakeHerdrClient({ session: 'jh-test', turns: [note, DONE] });
    const a = await startNudging(herdr);
    const job = await a.pull({}, item());
    await a.waitForStatus(job.id, 'finished', 8000);
    expect(await a.questionsOf(job.id)).toEqual([]);
    const types = (await a.events()).filter((e) => e.jobId === job.id).map((e) => e.type);
    expect(types.filter((type) => type.startsWith('question.'))).toEqual([]);
    expect(types).toContain('job.progressed');
    expect(herdr.prompts.map((p) => p.text)).toEqual([expect.stringContaining('Paint the shed'), STATUS_NOTE_NUDGE]);
  });

  it("sets the item's env plus HOPPER_JOB_ID on the job's tab", async () => {
    const herdr = createFakeHerdrClient({ session: 'jh-test', turns: [DONE] });
    const a = await start(herdr);
    const job = await a.pull({}, item());
    await a.waitForStatus(job.id, 'finished', 8000);
    expect(herdr.calls.find((c) => c.method === 'createTab')!.args[0]).toMatchObject({ env: { HOPPER_REPO: 'o/r', HOPPER_JOB_ID: job.id } });
  });

  it('HOPPER_KEEP_PANES=true leaves the finished pane open', async () => {
    const herdr = createFakeHerdrClient({ session: 'jh-test', turns: [DONE] });
    const a = await start(herdr, { HOPPER_KEEP_PANES: 'true' });
    const job = await a.pull({}, item());
    await a.waitForStatus(job.id, 'finished', 8000);
    await new Promise((r) => setTimeout(r, 100));
    expect(herdr.closed).toEqual([]);
  });

  it('an item with a payload herdr-claude rejects is created failed; health lists the executors', async () => {
    const a = await start(createFakeHerdrClient({ session: 'jh-test' }));
    expect((await a.pull({}, item({ prompt: '' }))).error).toContain('prompt');
    expect((await a.pull({}, item({ env: { 'bad-key': 'x' } }))).error).toContain('env key bad-key');
    expect((await a.api('GET', '/api/health')).body.executors).toEqual(['test', 'herdr-claude', 'scripted']);
  });
});
