// Harness adapters through the plugin contract (issue #3019 part 7): a custom executor plugin that runs a harness declares
// the adapter that reads it (`harness`), and reports each turn's token use through the execution context. Its jobs are
// metered as a built-in's are, its model calls are usage events with its own harness name, and the usage reads filter by
// it. Real daemon; the plugin is a file in the plugin dir, as an operator would add it.
import { dirname, join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { UsageEvent } from '../../src/domain/usage-events.ts';
import { writePlugin } from '../plugins/support.ts';
import { startTestApp, tempDbPath, type TestApp } from '../support/app.ts';

const apps: TestApp[] = [];
const cleanups: (() => void)[] = [];
afterEach(async () => {
  for (const a of apps.splice(0)) await a.stop();
  for (const c of cleanups.splice(0)) c();
});

/** An executor whose one turn spent one call of `fake-1`, read as harness `harness`. */
const agentJs = (id: string, declared: string, harness: string) => `export default {
  id: '${id}', role: 'executor', describe: 'an agent CLI of its own', ${declared}
  async detect() { return { status: 'available' }; },
  create(ctx) {
    return {
      name: ctx.instanceName, idempotent: true, validate: () => null,
      async run(c) {
        const call = { id: 'call-1', at: '2026-12-02T09:00:00.000Z', model: 'fake-1', input: 10, output: 20, cacheRead: 0, cacheWrite: 0 };
        c.tokenUse?.('session-1', { models: [{ model: 'fake-1', turns: 1, input: 10, output: 20, cacheRead: 0, cacheWrite: 0 }], first: call.at, last: call.at, calls: [call] }, '${harness}');
        return { kind: 'finished', result: { summary: 'done' } };
      },
    };
  },
};
`;

async function boot(plugins: { id: string; declared: string; harness: string }[]): Promise<TestApp> {
  const db = tempDbPath();
  cleanups.push(db.cleanup);
  for (const p of plugins) writePlugin(join(dirname(db.dbPath), 'plugins'), p.id, agentJs(p.id, p.declared, p.harness), 'index.js');
  const a = await startTestApp({ dbPath: db.dbPath, plugins: { executors: [{ name: 'test', plugin: 'test' }, ...plugins.map((p) => ({ name: p.id, plugin: p.id }))] } });
  apps.push(a);
  return a;
}

interface JobUsage { events: UsageEvent[]; metering: { metered: boolean; harness?: string; sources?: string[]; why?: string } }

describe('a custom executor\'s harness adapter', () => {
  it('meters its jobs, keeps its calls as usage events of its own harness, and filters by that harness', async () => {
    const a = await boot([{ id: 'my-agent', declared: "harness: { harness: 'my-agent', sources: ['print'] },", harness: 'my-agent' }]);
    const job = await a.pull({}, { executor: 'my-agent', prompt: 'Paint the shed' });
    await a.waitForStatus(job.id, 'finished');

    const usage = await a.api<JobUsage>('GET', `/api/jobs/${job.id}/usage`);
    expect(usage.body.metering).toEqual({ metered: true, harness: 'my-agent', sources: ['print'] });
    expect(usage.body.events).toMatchObject([{ id: 'call-1', harness: 'my-agent', source: 'print', model: 'fake-1', input: 10, output: 20 }]);
    expect((await a.api<{ events: UsageEvent[] }>('GET', '/api/usage/events?harness=my-agent')).body.events.map((e) => e.id)).toEqual(['call-1']);
    expect((await a.api('GET', '/api/usage/events?harness=Not%20a%20harness')).status).toBe(400);

    // An admin may turn its events off as a built-in's: Settings lists its harness after the built-ins.
    expect((await a.api<{ harnesses: string[] }>('GET', '/api/usage/event-settings')).body.harnesses).toEqual(['claude-code', 'codex', 'cursor-agent', 'opencode', 'omp', 'my-agent']);
    const token = await a.login();
    expect((await a.ui('/ui/api/usage/event-settings', { off: ['my-agent'] }, { token })).body).toMatchObject({ off: ['my-agent'] });
    expect((await a.api<JobUsage>('GET', `/api/jobs/${job.id}/usage`)).body.metering).toEqual({ metered: false, why: 'usage events are off for the my-agent harness in Settings' });
    expect((await a.ui('/ui/api/usage/event-settings', { off: ['Not a harness'] }, { token })).status).toBe(400);
  });

  it('says a custom executor that declares no adapter is unmetered, and keeps no event of a harness that is no harness name', async () => {
    const a = await boot([
      { id: 'quiet-agent', declared: '', harness: 'quiet-agent' },
      { id: 'odd-agent', declared: "harness: { harness: 'odd-agent', sources: ['print'] },", harness: 'Odd Agent' },
    ]);
    const quiet = await a.pull({}, { executor: 'quiet-agent', prompt: 'Paint the shed' });
    await a.waitForStatus(quiet.id, 'finished');
    expect((await a.api<JobUsage>('GET', `/api/jobs/${quiet.id}/usage`)).body.metering).toEqual({ metered: false, why: 'no harness adapter reads the quiet-agent executor yet' });

    const odd = await a.pull({}, { executor: 'odd-agent', prompt: 'Paint the shed' });
    await a.waitForStatus(odd.id, 'finished');
    expect((await a.api<JobUsage>('GET', `/api/jobs/${odd.id}/usage`)).body.events).toEqual([]);
    // The token ledger still counts the turn.
    expect(a.user().store.tokenLedger.list({ jobId: odd.id })).toHaveLength(1);
  });
});
