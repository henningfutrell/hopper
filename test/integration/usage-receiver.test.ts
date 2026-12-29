// The usage receiver (issue #3019 part 4), through the real daemon and its HTTP server: with the receiver on for Claude
// Code, a job is given the receiver's URL (HOPPER_OTEL_LOGS_URL), and `POST /job/otel/v1/logs` with the job's proxy token
// keeps each `claude_code.api_request` its Claude exports as a usage event of that job, at once. The same call read later
// from the session log is kept once, and gives it its tool calls. Off by default: then the job is given no URL and the route
// keeps nothing. No event holds text. Part 5: codex too — its `response.completed` events kept at once, and its print
// answer's events for the same turn then passed over, so each call counts once; the token ledger stays the answer's rollup.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { ADMIN_ID } from '../../src/domain/users.ts';
import { keepTokenUse } from '../../src/engine/checkpoints.ts';
import type { UsageEvent } from '../../src/domain/usage-events.ts';
import { running, start, stopGitProxies, type Started } from '../support/git-proxy.ts';

afterEach(stopGitProxies);

const s = (key: string, v: string) => ({ key, value: { stringValue: v } });
const n = (key: string, v: number) => ({ key, value: { intValue: v } });
const CLOCK = { now: () => new Date() };
const SECRET_TEXT = 'the prompt text of the job';
const otlp = (session: string, records: { id: string; at: string }[]) => ({
  resourceLogs: [{
    resource: { attributes: [s('service.name', 'claude-code')] },
    scopeLogs: [{ scope: { name: 'com.anthropic.claude_code.events' }, logRecords: [
      { body: { stringValue: 'claude_code.user_prompt' }, attributes: [s('session.id', session), s('event.name', 'user_prompt'), s('prompt', SECRET_TEXT)] },
      ...records.map((r) => ({ body: { stringValue: 'claude_code.api_request' }, attributes: [
        s('session.id', session), s('event.name', 'api_request'), s('event.timestamp', r.at), s('prompt.id', 'prompt-1'), s('request_id', r.id),
        s('model', 'claude-opus-5-5'), n('input_tokens', 10), n('output_tokens', 100), n('cache_read_tokens', 1000), n('cache_creation_tokens', 500), n('duration_ms', 900), s('effort', 'high'),
      ] })),
    ] }],
  }],
});

const codexOtlp = (thread: string, at: string) => ({
  resourceLogs: [{
    resource: { attributes: [s('service.name', 'codex_exec')] },
    scopeLogs: [{ scope: { name: 'codex_otel.log_only' }, logRecords: [
      { attributes: [s('event.name', 'codex.user_prompt'), s('prompt', SECRET_TEXT), s('event.timestamp', at), s('conversation.id', thread), s('model', 'gpt-5.5')] },
      { attributes: [s('event.name', 'codex.sse_event'), s('event.kind', 'response.completed'), s('input_token_count', '10'), s('output_token_count', '10'), s('cached_token_count', '0'),
        s('event.timestamp', at), s('conversation.id', thread), s('model', 'gpt-5.5')] },
    ] }],
  }],
});

async function atWork(receiver: boolean | ('claude-code' | 'codex')[]) {
  const t = await start();
  const store = t.app.user(ADMIN_ID).store;
  if (receiver) store.settings.setUsageEvents({ off: [], retentionDays: 90, receiver: receiver === true ? ['claude-code'] : receiver, proxy: [] });
  const r = await running(t);
  const token = readFileSync(join(t.root, r.env.HOPPER_TOKEN_FILE!), 'utf8').trim();
  const send = (body: unknown, o: { auth?: string; type?: string } = {}) => fetch(new URL('/job/otel/v1/logs', r.env.HOPPER_URL), {
    method: 'POST', headers: { authorization: o.auth ?? `Bearer ${token}`, 'content-type': o.type ?? 'application/json' }, body: typeof body === 'string' ? body : JSON.stringify(body),
  });
  return { t, r, store, send };
}

const eventsOf = (t: Started, jobId: string): UsageEvent[] => t.app.user(ADMIN_ID).store.usageEvents.list({ jobId });

describe('the usage receiver', () => {
  it('on for Claude Code: the job gets the receiver URL, and its exported calls are kept at once as its usage events, once each', async () => {
    const { t, r, send } = await atWork(true);
    expect(r.env.HOPPER_OTEL_LOGS_URL).toBe(new URL('/job/otel/v1/logs', r.env.HOPPER_URL).toString());
    expect(r.env.HOPPER_OTEL_HARNESSES).toBe('claude-code');
    const body = otlp('sess-1', [{ id: 'req_1', at: '2026-12-03T02:00:00.000Z' }, { id: 'req_2', at: '2026-12-03T02:00:05.000Z' }]);
    const sent = await send(body);
    expect(sent.status).toBe(200);
    expect(await sent.json()).toEqual({});
    // The exporter sends a batch again after a lost answer: each call is kept once.
    expect((await send(body)).status).toBe(200);
    const events = eventsOf(t, r.job.id);
    expect(events.map((e) => e.id).sort()).toEqual(['req_1', 'req_2']);
    expect(events[0]).toMatchObject({ jobId: r.job.id, session: 'sess-1', harness: 'claude-code', source: 'otel', model: 'claude-opus-5-5', turn: 'prompt-1', effort: 'high', input: 10, output: 100, cacheRead: 1000, cacheWrite: 500, durationMs: 900, provider: 'anthropic' });
    expect(events[0]).not.toHaveProperty('costUsd');
    expect(JSON.stringify(events)).not.toContain(SECRET_TEXT);
  });

  it('the same call read from the session log later is kept once, and the log gives it its tool calls', async () => {
    const { t, r, store, send } = await atWork(true);
    await send(otlp('sess-1', [{ id: 'req_1', at: '2026-12-03T02:00:00.000Z' }]));
    const [kept] = eventsOf(t, r.job.id);
    expect(store.usageEvents.add([{ ...kept!, source: 'log', toolCalls: 2 }])).toBe(0);
    expect(eventsOf(t, r.job.id)).toEqual([{ ...kept!, toolCalls: 2 }]);
  });

  it('off (the default): the job gets no receiver URL, and the route keeps nothing', async () => {
    const { t, r, send } = await atWork(false);
    expect(r.env.HOPPER_OTEL_LOGS_URL).toBeUndefined();
    expect(r.env.HOPPER_OTEL_HARNESSES).toBeUndefined();
    const sent = await send(otlp('sess-1', [{ id: 'req_1', at: '2026-12-03T02:00:00.000Z' }]));
    expect(sent.status).toBe(403);
    expect(await sent.text()).toContain('the usage receiver is off');
    expect(eventsOf(t, r.job.id)).toEqual([]);
  });

  it('on for codex only: its calls are kept at once, a Claude export is refused, and the print answer of the same turn adds no event', async () => {
    const { t, r, store, send } = await atWork(['codex']);
    expect(r.env.HOPPER_OTEL_HARNESSES).toBe('codex');
    const refused = await send(otlp('sess-1', [{ id: 'req_1', at: '2026-12-03T02:00:00.000Z' }]));
    expect(await refused.json()).toMatchObject({ partialSuccess: { rejectedLogRecords: 1 } });
    expect((await send(codexOtlp('thread-1', '2026-12-03T02:00:01.000Z'))).status).toBe(200);
    const [kept] = eventsOf(t, r.job.id);
    expect(kept).toMatchObject({ id: 'thread-1@2026-12-03T02:00:01.000Z:r0', session: 'thread-1', harness: 'codex', source: 'otel', model: 'gpt-5.5', provider: 'openai', input: 10, output: 10 });
    // The turn's answer, read after codex exited: the ledger counts it, the events do not count it again.
    const job = store.jobs.get(r.job.id)!;
    const turn = { id: 'thread-1@2026-12-03T02:00:00.500Z:0', model: 'gpt-5.5', at: '2026-12-03T02:00:00.500Z', input: 10, output: 10, cacheRead: 0, cacheWrite: 0, status: 'ok' as const };
    keepTokenUse({ store, clock: CLOCK }, job, 'thread-1', { models: [{ model: 'gpt-5.5', turns: 1, input: 10, output: 10, cacheRead: 0, cacheWrite: 0 }], first: '2026-12-03T02:00:00.500Z', last: '2026-12-03T02:00:02.000Z', calls: [turn] }, 'codex');
    expect(eventsOf(t, r.job.id).map((e) => e.id)).toEqual(['thread-1@2026-12-03T02:00:01.000Z:r0']);
    expect(store.tokenLedger.list({ jobId: r.job.id })).toMatchObject([{ session: 'thread-1', input: 10, output: 10 }]);
    expect(JSON.stringify(eventsOf(t, r.job.id))).not.toContain(SECRET_TEXT);
  });

  // Issue #3023 part 34: the print answer knows the prompt the hopper sent; the receiver's calls do not. So the turn's prompt
  // hash goes on the first call the receiver kept of that turn, once.
  it('a codex turn the receiver kept gives its prompt hash to the first call of the turn the receiver kept, and to no other', async () => {
    const { t, r, store, send } = await atWork(['codex']);
    await send(codexOtlp('thread-1', '2026-12-03T02:00:01.000Z'));
    await send(codexOtlp('thread-1', '2026-12-03T02:00:03.000Z'));
    await send(codexOtlp('thread-0', '2026-12-03T02:00:01.500Z'));
    const job = store.jobs.get(r.job.id)!;
    const use = (hash: string, first: string) => ({ models: [{ model: 'gpt-5.5', turns: 1, input: 10, output: 10, cacheRead: 0, cacheWrite: 0 }], first, last: '2026-12-03T02:00:04.000Z',
      calls: [{ id: `thread-1@${first}:0`, model: 'gpt-5.5', at: first, input: 10, output: 10, cacheRead: 0, cacheWrite: 0, status: 'ok' as const, promptHash: hash }] });
    keepTokenUse({ store, clock: CLOCK }, job, 'thread-1', use('0123456789abcdef', '2026-12-03T02:00:00.500Z'), 'codex');
    const hashes = () => Object.fromEntries(eventsOf(t, r.job.id).map((e) => [e.id, e.promptHash]));
    expect(hashes()).toEqual({ 'thread-1@2026-12-03T02:00:01.000Z:r0': '0123456789abcdef', 'thread-1@2026-12-03T02:00:03.000Z:r0': undefined, 'thread-0@2026-12-03T02:00:01.500Z:r0': undefined });
    // The next turn's answer: its first call is the next one with no prompt hash from its start, never one marked already.
    keepTokenUse({ store, clock: CLOCK }, job, 'thread-1', use('fedcba9876543210', '2026-12-03T02:00:02.000Z'), 'codex');
    expect(hashes()).toMatchObject({ 'thread-1@2026-12-03T02:00:01.000Z:r0': '0123456789abcdef', 'thread-1@2026-12-03T02:00:03.000Z:r0': 'fedcba9876543210' });
  });

  it('a codex turn the receiver kept nothing of keeps its print answer\'s events, as with the receiver off', async () => {
    const { t, r, store } = await atWork(['codex']);
    const job = store.jobs.get(r.job.id)!;
    const turn = { id: 'thread-2@2026-12-03T02:00:00.500Z:0', model: 'gpt-5.5', at: '2026-12-03T02:00:00.500Z', input: 10, output: 10, cacheRead: 0, cacheWrite: 0, status: 'ok' as const };
    keepTokenUse({ store, clock: CLOCK }, job, 'thread-2', { models: [{ model: 'gpt-5.5', turns: 1, input: 10, output: 10, cacheRead: 0, cacheWrite: 0 }], first: '2026-12-03T02:00:00.500Z', last: '2026-12-03T02:00:02.000Z', calls: [turn] }, 'codex');
    expect(eventsOf(t, r.job.id)).toMatchObject([{ id: turn.id, source: 'print' }]);
  });

  it('a token that is no job\'s, protobuf, and a body that is not JSON are refused', async () => {
    const { send } = await atWork(true);
    const stranger = await send(otlp('sess-1', []), { auth: 'Bearer not-a-token' });
    expect(stranger.status).toBe(401);
    expect((await send('x', { type: 'application/x-protobuf' })).status).toBe(415);
    expect((await send('{not json')).status).toBe(400);
  });
});
