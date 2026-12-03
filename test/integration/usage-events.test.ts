// The usage events (issue #3019, part 1): each model call of a job's harness, read from the same session log the token
// ledger reads — at each checkpoint, and once more as the run ends —, kept once by its request id, and summing to the
// ledger's rows. GET /api/usage/events pages them; GET /api/jobs/:id/usage says how the job's harness is metered and the
// model it asked for next to the models it ran. No event holds text of the log. Real daemon over the fake herdr, as
// token-ledger.test.ts.
import { homedir } from 'node:os';
import { gzipSync } from 'node:zlib';
import { afterEach, describe, expect, it } from 'vitest';
import type { CheckpointCapture } from '../../src/domain/types.ts';
import { eventTotals, type UsageEvent } from '../../src/domain/usage-events.ts';
import { USAGE_EVENT_COLUMNS } from '../../src/store/usage-events.ts';
import { createFakeHerdrClient, type FakeHerdrClient } from '../../src/executors/herdr/index.ts';
import { startTestApp, tempDbPath, type TestApp } from '../support/app.ts';
import { waitFor } from '../support/wait.ts';

const apps: TestApp[] = [];
const cleanups: (() => void)[] = [];

const WORKING = { steps: ['● Sanding'], output: [], end: 'working' as const };
const DONE = { output: ['● Painted the shed blue.', '  HOPPER_DONE'] };
const EXECUTORS = [{ name: 'test', plugin: 'test' }, { name: 'herdr-claude', plugin: 'herdr-claude', options: { pollMs: 10, idleNudgeMs: 5000, promptSteadyMs: 100 } }];
const item = { executor: 'herdr-claude', prompt: 'Paint the shed', env: {} };
const tree = (): string => `${homedir()}/shed`;
const SECRET_TEXT = 'the prompt text of the job';

const assistant = (id: string, model: string, usage: object, at = '2026-10-21T08:00:00.000Z', content: object[] = [{ type: 'text', text: SECRET_TEXT }]): string =>
  JSON.stringify({ type: 'assistant', timestamp: at, requestId: `req_${id}`, message: { id, model, content, usage } });
const capture = (lines: string[]): CheckpointCapture => ({
  taken: { branch: 'hopper/shed', base: 'b'.repeat(40), head: 'c'.repeat(40), commits: [], patch: gzipSync(''), session: gzipSync(`${lines.join('\n')}\n`) },
});
const ONE = [
  JSON.stringify({ type: 'user', message: { content: SECRET_TEXT } }),
  assistant('m1', 'claude-opus-5-5', { input_tokens: 10, output_tokens: 100, cache_read_input_tokens: 1000, cache_creation_input_tokens: 500, service_tier: 'priority' }, '2026-10-21T08:00:00.000Z',
    [{ type: 'tool_use', id: 'toolu_1', name: 'Bash', input: { command: `echo ${SECRET_TEXT}` } }]),
];
const TWO = [...ONE,
  // The same message again, as it streamed: one call.
  ONE[1]!,
  assistant('m2', 'claude-haiku-4-5', { input_tokens: 5, output_tokens: 50, cache_read_input_tokens: 2000, cache_creation_input_tokens: 0 }, '2026-10-21T08:05:00.000Z'),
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

interface JobUsage { events: UsageEvent[]; metering: { metered: boolean; harness?: string; sources?: string[]; why?: string }; routing: { requested?: string; served: string[]; differs: boolean } }

describe('the usage events', () => {
  it('keeps each model call once as the session grows, and sums to the token ledger', async () => {
    const machine: { checkpoint: CheckpointCapture } = { checkpoint: capture(ONE) };
    const herdr = createFakeHerdrClient(Object.assign(machine, { session: 'jh-test', turns: [WORKING], repositories: [tree()] }));
    const a = await boot(herdr);
    const job = await a.pull({}, item);
    await a.waitForStatus(job.id, 'running');
    await waitFor(() => herdr.prompts.length > 0, { what: 'the prompt sent' });
    const { agentSession } = await a.job(job.id);
    const { store } = a.user();

    await a.user().engine.checkpoints.take(job.id);
    expect(store.usageEvents.list({ jobId: job.id })).toMatchObject([{ id: 'req_m1', session: agentSession, harness: 'claude-code', source: 'log', provider: 'anthropic', model: 'claude-opus-5-5', at: '2026-10-21T08:00:00.000Z', machineId: 'local', input: 10, output: 100, cacheRead: 1000, cacheWrite: 500, toolCalls: 1, serviceTier: 'priority' }]);

    machine.checkpoint = capture(TWO);
    await a.user().engine.checkpoints.take(job.id);
    // Read again, the session's first call is not kept twice.
    await a.user().engine.checkpoints.take(job.id);
    const events = store.usageEvents.list({ jobId: job.id });
    expect(events.map((e) => e.id)).toEqual(['req_m2', 'req_m1']);
    // Opus 5.5: $4 in, $20 out, $0.20 cache read, a cache write 1.25 × input; unrounded.
    expect(events[1]!.costUsd).toBeCloseTo((10 * 4 + 100 * 20 + 1000 * 0.2 + 500 * 5) / 1e6, 12);

    // The events sum to the ledger's rows, model by model.
    const totals = eventTotals(events);
    for (const row of store.tokenLedger.list({ jobId: job.id })) {
      expect(totals.get(row.model)).toEqual({ input: row.input, output: row.output, cacheRead: row.cacheRead, cacheWrite: row.cacheWrite, calls: row.turns });
    }
    expect(totals.size).toBe(store.tokenLedger.list({ jobId: job.id }).length);

    // No column of an event holds text of the log: neither the prompt nor the tool's command.
    expect(USAGE_EVENT_COLUMNS.length).toBe(27);
    expect(JSON.stringify(events)).not.toContain(SECRET_TEXT);
    expect(JSON.stringify(events)).not.toContain('echo');
  });

  it('pages the events and filters them, and says how a job is metered', async () => {
    const herdr = createFakeHerdrClient({ session: 'jh-test', turns: [DONE], repositories: [tree()], checkpoint: capture(TWO) });
    const a = await boot(herdr);
    const job = await a.pull({}, item);
    await a.waitForStatus(job.id, 'finished');

    type Page = { events: UsageEvent[]; next?: string };
    const first = await a.api<Page>('GET', '/api/usage/events?limit=1');
    expect(first.status).toBe(200);
    expect(first.body.events.map((e) => e.id)).toEqual(['req_m2']);
    expect(first.body.next).toBe('2026-10-21T08:05:00.000Z|req_m2');
    const second = await a.api<Page>('GET', `/api/usage/events?limit=1&before=${encodeURIComponent(first.body.next!)}`);
    expect(second.body.events.map((e) => e.id)).toEqual(['req_m1']);
    expect(second.body.next).toBeUndefined();

    expect((await a.api<Page>('GET', '/api/usage/events?model=claude-haiku-4-5')).body.events.map((e) => e.id)).toEqual(['req_m2']);
    expect((await a.api<Page>('GET', '/api/usage/events?harness=codex')).body.events).toEqual([]);
    expect((await a.api<Page>('GET', '/api/usage/events?since=2026-10-21T08:01:00Z')).body.events.map((e) => e.id)).toEqual(['req_m2']);
    expect((await a.api<Page>('GET', '/api/usage/events?until=2026-10-21T08:01:00Z')).body.events.map((e) => e.id)).toEqual(['req_m1']);
    expect((await a.api<Page>(`GET`, `/api/usage/events?job=${job.id}`)).body.events).toHaveLength(2);
    // The test job names no repository.
    expect((await a.api<Page>('GET', '/api/usage/events?repo=o/shed')).body.events).toEqual([]);
    expect((await a.api('GET', '/api/usage/events?harness=colour')).status).toBe(400);

    const usage = await a.api<JobUsage>('GET', `/api/jobs/${job.id}/usage`);
    expect(usage.status).toBe(200);
    expect(usage.body.metering).toEqual({ metered: true, harness: 'claude-code', sources: ['log'] });
    expect(usage.body.routing).toEqual({ served: ['claude-haiku-4-5', 'claude-opus-5-5'], differs: false });
    expect(JSON.stringify(usage.body)).not.toContain(SECRET_TEXT);
    expect((await a.api('GET', '/api/jobs/nope/usage')).status).toBe(404);
  });

  it('shows a job of an executor no adapter reads as unmetered, not as zero', async () => {
    const herdr = createFakeHerdrClient({ session: 'jh-test', turns: [DONE], repositories: [tree()] });
    const a = await boot(herdr);
    const job = await a.pull({}, { executor: 'test', prompt: 'Paint the shed', env: {} });
    const usage = await a.api<JobUsage>('GET', `/api/jobs/${job.id}/usage`);
    expect(usage.body).toEqual({ events: [], metering: { metered: false, why: 'no harness adapter reads the test executor yet' }, routing: { served: [], differs: false } });
  });
});
