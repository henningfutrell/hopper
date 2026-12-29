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
// The day of the calls, 40 days back: past a 30-day retention, inside a 60-day one and the settings' 90 days. The daemon
// prunes by the real clock, so a fixed date would fail once its retention ended.
const dayAfter = (from: number, days: number): string => new Date(from + days * 86_400_000).toISOString().slice(0, 10);
const DAY = dayAfter(Date.now(), -40);

const assistant = (id: string, model: string, usage: object, at = `${DAY}T08:00:00.000Z`, content: object[] = [{ type: 'text', text: SECRET_TEXT }]): string =>
  JSON.stringify({ type: 'assistant', timestamp: at, requestId: `req_${id}`, message: { id, model, content, usage } });
const capture = (lines: string[]): CheckpointCapture => ({
  taken: { branch: 'hopper/shed', base: 'b'.repeat(40), head: 'c'.repeat(40), commits: [], patch: gzipSync(''), session: gzipSync(`${lines.join('\n')}\n`) },
});
const ONE = [
  JSON.stringify({ type: 'user', message: { content: SECRET_TEXT } }),
  assistant('m1', 'claude-opus-5-5', { input_tokens: 10, output_tokens: 100, cache_read_input_tokens: 1000, cache_creation_input_tokens: 500, service_tier: 'priority' }, `${DAY}T08:00:00.000Z`,
    [{ type: 'tool_use', id: 'toolu_1', name: 'Bash', input: { command: `echo ${SECRET_TEXT}` } }]),
];
const TWO = [...ONE,
  // The same message again, as it streamed: one call.
  ONE[1]!,
  assistant('m2', 'claude-haiku-4-5', { input_tokens: 5, output_tokens: 50, cache_read_input_tokens: 2000, cache_creation_input_tokens: 0 }, `${DAY}T08:05:00.000Z`),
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
    expect(store.usageEvents.list({ jobId: job.id })).toMatchObject([{ id: 'req_m1', session: agentSession, harness: 'claude-code', source: 'log', provider: 'anthropic', model: 'claude-opus-5-5', at: `${DAY}T08:00:00.000Z`, machineId: 'local', input: 10, output: 100, cacheRead: 1000, cacheWrite: 500, toolCalls: 1, serviceTier: 'priority' }]);

    machine.checkpoint = capture(TWO);
    await a.user().engine.checkpoints.take(job.id);
    // Read again, the session's first call is not kept twice.
    await a.user().engine.checkpoints.take(job.id);
    const events = store.usageEvents.list({ jobId: job.id });
    expect(events.map((e) => e.id)).toEqual(['req_m2', 'req_m1']);
    // An event keeps the counts the log reports, and no cost.
    expect(events[1]).toMatchObject({ input: 10, output: 100, cacheRead: 1000, cacheWrite: 500 });
    expect(events[1]).not.toHaveProperty('costUsd');

    // The events sum to the ledger's rows, model by model.
    const totals = eventTotals(events);
    for (const row of store.tokenLedger.list({ jobId: job.id })) {
      expect(totals.get(row.model)).toEqual({ input: row.input, output: row.output, cacheRead: row.cacheRead, cacheWrite: row.cacheWrite, calls: row.turns });
    }
    expect(totals.size).toBe(store.tokenLedger.list({ jobId: job.id }).length);

    // No column of an event holds text of the log: neither the prompt nor the tool's command.
    expect(USAGE_EVENT_COLUMNS.length).toBe(29);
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
    expect(first.body.next).toBe(`${DAY}T08:05:00.000Z|req_m2`);
    const second = await a.api<Page>('GET', `/api/usage/events?limit=1&before=${encodeURIComponent(first.body.next!)}`);
    expect(second.body.events.map((e) => e.id)).toEqual(['req_m1']);
    expect(second.body.next).toBeUndefined();

    expect((await a.api<Page>('GET', '/api/usage/events?model=claude-haiku-4-5')).body.events.map((e) => e.id)).toEqual(['req_m2']);
    expect((await a.api<Page>('GET', '/api/usage/events?harness=codex')).body.events).toEqual([]);
    expect((await a.api<Page>('GET', `/api/usage/events?since=${DAY}T08:01:00Z`)).body.events.map((e) => e.id)).toEqual(['req_m2']);
    expect((await a.api<Page>('GET', `/api/usage/events?until=${DAY}T08:01:00Z`)).body.events.map((e) => e.id)).toEqual(['req_m1']);
    expect((await a.api<Page>(`GET`, `/api/usage/events?job=${job.id}`)).body.events).toHaveLength(2);
    // The test job names no repository.
    expect((await a.api<Page>('GET', '/api/usage/events?repo=o/shed')).body.events).toEqual([]);
    expect((await a.api('GET', '/api/usage/events?harness=Not%20a%20harness')).status).toBe(400);

    const usage = await a.api<JobUsage>('GET', `/api/jobs/${job.id}/usage`);
    expect(usage.status).toBe(200);
    expect(usage.body.metering).toEqual({ metered: true, harness: 'claude-code', sources: ['log'] });
    expect(usage.body.routing).toEqual({ served: ['claude-haiku-4-5', 'claude-opus-5-5'], differs: false });
    expect(JSON.stringify(usage.body)).not.toContain(SECRET_TEXT);
    expect((await a.api('GET', '/api/jobs/nope/usage')).status).toBe(404);
  });

  it('keeps no events of a harness an admin turned off, and drops events past the retention (part 3)', async () => {
    const machine: { checkpoint: CheckpointCapture } = { checkpoint: capture(ONE) };
    const herdr = createFakeHerdrClient(Object.assign(machine, { session: 'jh-test', turns: [WORKING], repositories: [tree()] }));
    const a = await boot(herdr);
    const token = await a.login();
    type Settings = { off: string[]; retentionDays: number; receiver: string[]; pruned?: number; harnesses?: string[] };
    expect((await a.api<Settings>('GET', '/api/usage/event-settings')).body).toEqual({ off: [], retentionDays: 90, receiver: [], proxy: [], harnesses: ['claude-code', 'codex', 'cursor-agent', 'opencode', 'omp'] });

    const job = await a.pull({}, item);
    await a.waitForStatus(job.id, 'running');
    await waitFor(() => herdr.prompts.length > 0, { what: 'the prompt sent' });
    const { store } = a.user();
    await a.user().engine.checkpoints.take(job.id);
    expect(store.usageEvents.list({ jobId: job.id })).toHaveLength(1);

    // Off for Claude Code: the ledger still counts the session, but no new event is kept.
    const off = await a.ui<Settings>('/ui/api/usage/event-settings', { off: ['claude-code'] }, { token });
    expect(off.status).toBe(200);
    expect(off.body).toEqual({ off: ['claude-code'], retentionDays: 90, receiver: [], proxy: [], pruned: 0 });
    machine.checkpoint = capture(TWO);
    await a.user().engine.checkpoints.take(job.id);
    expect(store.usageEvents.list({ jobId: job.id }).map((e) => e.id)).toEqual(['req_m1']);
    expect(store.tokenLedger.list({ jobId: job.id }).map((r) => r.model).sort()).toEqual(['claude-haiku-4-5', 'claude-opus-5-5']);
    expect((await a.api<JobUsage>('GET', `/api/jobs/${job.id}/usage`)).body.metering).toEqual({ metered: false, why: 'usage events are off for the claude-code harness in Settings' });
    expect(store.events.recent(10, ['usage_events.settings_changed']).map((e) => e.data)).toEqual([
      { from: { off: [], retentionDays: 90, receiver: [], proxy: [] }, to: { off: ['claude-code'], retentionDays: 90, receiver: [], proxy: [] }, by: expect.any(String) },
    ]);

    // The events are 40 days old: a 30-day retention drops them at once.
    const short = await a.ui<Settings>('/ui/api/usage/event-settings', { off: [], retentionDays: 30 }, { token });
    expect(short.body).toEqual({ off: [], retentionDays: 30, receiver: [], proxy: [], pruned: 1 });
    expect(store.usageEvents.list({ jobId: job.id })).toEqual([]);
    // And the next checkpoint keeps none of them again.
    await a.user().engine.checkpoints.take(job.id);
    expect(store.usageEvents.list({ jobId: job.id })).toEqual([]);

    expect((await a.ui('/ui/api/usage/event-settings', { retentionDays: 0 }, { token })).status).toBe(400);
    expect((await a.ui('/ui/api/usage/event-settings', { off: ['Not a harness'] }, { token })).status).toBe(400);
    expect((await a.ui('/ui/api/usage/event-settings', {}, { token })).status).toBe(400);
    // The receiver (part 4): on for Claude Code, kept, and a harness it does not read refused; codex it reads (part 5).
    expect((await a.ui<Settings>('/ui/api/usage/event-settings', { receiver: ['claude-code'] }, { token })).body).toEqual({ off: [], retentionDays: 30, receiver: ['claude-code'], proxy: [], pruned: 0 });
    expect((await a.api<Settings>('GET', '/api/usage/event-settings')).body).toMatchObject({ off: [], retentionDays: 30, receiver: ['claude-code'] });
    expect((await a.ui('/ui/api/usage/event-settings', { receiver: ['opencode'] }, { token })).status).toBe(400);
    expect((await a.ui<Settings>('/ui/api/usage/event-settings', { receiver: ['codex', 'claude-code'] }, { token })).body).toMatchObject({ receiver: ['claude-code', 'codex'] });
  });

  it('keeps a job\'s events no longer than its routing policy\'s retention (issue #3020 part 8)', async () => {
    const herdr = createFakeHerdrClient({ session: 'jh-test', turns: [WORKING], repositories: [tree()], checkpoint: capture(TWO) });
    const a = await boot(herdr);
    const token = await a.login();
    // A 60-day retention keeps the events of DAY for 20 days more; the settings' 90 days are longer.
    expect((await a.ui('/ui/api/routing-policy/org', { rules: [{ name: 'short', layer: 'org', guard: { usageRetentionDays: 60 } }] }, { token })).status).toBe(200);
    const job = await a.pull({}, item);
    await a.waitForStatus(job.id, 'running');
    await waitFor(() => herdr.prompts.length > 0, { what: 'the prompt sent' });
    expect((await a.job(job.id)).spec.routingPolicy?.usage).toEqual({ promptRules: true, contentChecks: true, retentionDays: 60 });
    const { store } = a.user();
    await a.user().engine.checkpoints.take(job.id);
    expect(store.usageEvents.list({ jobId: job.id })).toHaveLength(2);
    const end = dayAfter(Date.parse(DAY), 60);
    // The settings' cut keeps them; their own retention ends 60 days after each one.
    expect(store.usageEvents.prune('2026-01-01T00:00:00.000Z', `${end}T07:59:00.000Z`)).toBe(0);
    expect(store.usageEvents.prune('2026-01-01T00:00:00.000Z', `${end}T08:01:00.000Z`)).toBe(1);
    expect(store.usageEvents.list({ jobId: job.id }).map((e) => e.id)).toEqual(['req_m2']);
  });

  it('keeps none of a job\'s events past its routing policy\'s retention', async () => {
    const herdr = createFakeHerdrClient({ session: 'jh-test', turns: [WORKING], repositories: [tree()], checkpoint: capture(TWO) });
    const a = await boot(herdr);
    const token = await a.login();
    expect((await a.ui('/ui/api/routing-policy/org', { rules: [{ name: 'short', layer: 'org', guard: { usageRetentionDays: 7 } }] }, { token })).status).toBe(200);
    const job = await a.pull({}, item);
    await a.waitForStatus(job.id, 'running');
    await waitFor(() => herdr.prompts.length > 0, { what: 'the prompt sent' });
    await a.user().engine.checkpoints.take(job.id);
    expect(a.user().store.usageEvents.list({ jobId: job.id })).toEqual([]);
    expect(a.user().store.tokenLedger.list({ jobId: job.id })).toHaveLength(2);
  });

  it('shows a job of an executor no adapter reads as unmetered, not as zero', async () => {
    const herdr = createFakeHerdrClient({ session: 'jh-test', turns: [DONE], repositories: [tree()] });
    const a = await boot(herdr);
    const job = await a.pull({}, { executor: 'test', prompt: 'Paint the shed', env: {} });
    const usage = await a.api<JobUsage>('GET', `/api/jobs/${job.id}/usage`);
    expect(usage.body).toEqual({ events: [], metering: { metered: false, why: 'no harness adapter reads the test executor yet' }, routing: { served: [], differs: false } });
  });
});
