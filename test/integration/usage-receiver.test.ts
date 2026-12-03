// The usage receiver (issue #3019 part 4), through the real daemon and its HTTP server: with the receiver on for Claude
// Code, a job is given the receiver's URL (HOPPER_OTEL_LOGS_URL), and `POST /job/otel/v1/logs` with the job's proxy token
// keeps each `claude_code.api_request` its Claude exports as a usage event of that job, at once. The same call read later
// from the session log is kept once, and gives it its tool calls. Off by default: then the job is given no URL and the route
// keeps nothing. No event holds text.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { ADMIN_ID } from '../../src/domain/users.ts';
import type { UsageEvent } from '../../src/domain/usage-events.ts';
import { running, start, stopGitProxies, type Started } from '../support/git-proxy.ts';

afterEach(stopGitProxies);

const s = (key: string, v: string) => ({ key, value: { stringValue: v } });
const n = (key: string, v: number) => ({ key, value: { intValue: v } });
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

async function atWork(receiver: boolean) {
  const t = await start();
  const store = t.app.user(ADMIN_ID).store;
  if (receiver) store.settings.setUsageEvents({ off: [], retentionDays: 90, receiver: ['claude-code'] });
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
    const body = otlp('sess-1', [{ id: 'req_1', at: '2026-12-03T02:00:00.000Z' }, { id: 'req_2', at: '2026-12-03T02:00:05.000Z' }]);
    const sent = await send(body);
    expect(sent.status).toBe(200);
    expect(await sent.json()).toEqual({});
    // The exporter sends a batch again after a lost answer: each call is kept once.
    expect((await send(body)).status).toBe(200);
    const events = eventsOf(t, r.job.id);
    expect(events.map((e) => e.id).sort()).toEqual(['req_1', 'req_2']);
    expect(events[0]).toMatchObject({ jobId: r.job.id, session: 'sess-1', harness: 'claude-code', source: 'otel', model: 'claude-opus-5-5', turn: 'prompt-1', effort: 'high', input: 10, output: 100, cacheRead: 1000, cacheWrite: 500, durationMs: 900, provider: 'anthropic' });
    expect(events[0]!.costUsd).toBeGreaterThan(0);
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
    const sent = await send(otlp('sess-1', [{ id: 'req_1', at: '2026-12-03T02:00:00.000Z' }]));
    expect(sent.status).toBe(403);
    expect(await sent.text()).toContain('the usage receiver is off');
    expect(eventsOf(t, r.job.id)).toEqual([]);
  });

  it('a token that is no job\'s, protobuf, and a body that is not JSON are refused', async () => {
    const { send } = await atWork(true);
    const stranger = await send(otlp('sess-1', []), { auth: 'Bearer not-a-token' });
    expect(stranger.status).toBe(401);
    expect((await send('x', { type: 'application/x-protobuf' })).status).toBe(415);
    expect((await send('{not json')).status).toBe(400);
  });
});
