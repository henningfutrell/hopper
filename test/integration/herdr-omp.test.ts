// Real daemon, HTTP and Postgres; only the machine's HerdrClient port is scripted.
import { afterEach, describe, expect, it } from 'vitest';
import { createFakeHerdrClient } from '../../src/executors/herdr/index.ts';
import { startTestApp, tempDbPath, type TestApp } from '../support/app.ts';
import { waitFor } from '../support/wait.ts';
import { paneStateOf } from '../../src/executors/herdr/panes.ts';

let app: TestApp | undefined;
let cleanup: (() => void) | undefined;
afterEach(async () => { await app?.stop(); app = undefined; cleanup?.(); });

const PR = 'https://github.com/example/repo/pull/42';

describe('herdr-omp through the daemon', () => {
  it('skips first-run setup, asks for an answer, resumes the pane and finishes with its PR link', async () => {
    const herdr = createFakeHerdrClient({ session: 'hopper-test', ompSetupScreens: [
      ['omp', 'Setup step 1 of 2', 'Sign in to your providers', 'Esc skip'],
      ['omp', 'Setup step 2 of 2', 'Choose your default model', 'Esc skip'],
    ], turns: [
      { output: ['Which colour should the shed be?', 'HOPPER_ASK'] },
      { output: ['Painted the shed.', PR, 'HOPPER_DONE'] },
    ] });
    const db = tempDbPath(); cleanup = db.cleanup;
    app = await startTestApp({ dbPath: db.dbPath, plugins: {
      executors: [{ name: 'test', plugin: 'test' }, { name: 'herdr-omp', plugin: 'herdr-omp', options: { pollMs: 10, idleNudgeMs: 5000, promptSteadyMs: 20 } }],
    }, seams: { herdr } });
    const job = await app.pull({}, { executor: 'herdr-omp', prompt: 'Paint the shed' });
    const done = await app.waitForStatus(job.id, 'finished', 8000);
    expect(await app.questionsOf(job.id)).toMatchObject([{ status: 'answered', answeredBy: 'opus', detectedBy: 'marker' }]);
    expect(herdr.prompts.map((p) => p.text)).toEqual([expect.stringContaining('Paint the shed'), 'fake opus answer']);
    expect(done.result).toMatchObject({ summary: `Painted the shed.\n${PR}` });
    expect(herdr.agentStarts).toHaveLength(1);
    expect(herdr.agentStarts[0]).toMatchObject({ kind: 'omp' });
    expect(herdr.calls.some((c) => c.method === 'prompt')).toBe(false);
    expect(herdr.seeds).toEqual([]);
    const state = paneStateOf(done);
    expect(state).toBeDefined();
    await waitFor(() => herdr.closed.includes(state!.paneId));
  });
});
