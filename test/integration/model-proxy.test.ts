// The model proxy (issue #3108), through the real daemon and its HTTP server, a fake provider at the seam: off by default
// (the job gets no URL and the route refuses); on for opencode, a job's call goes through to the provider with its own
// sign-in unchanged, its answer streams back as it came, and the call is kept as a usage event (source `proxy`) with the
// served model, and as one `job` agent-call record with its prompt and answer (issue #3319 part 3). Only to a host on the
// job's egress allowlist, only an API key, only with the job's token. No event holds the text of a prompt or an answer.
import { createServer, type IncomingHttpHeaders, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { gunzipSync } from 'node:zlib';
import { afterEach, describe, expect, it } from 'vitest';
import { ADMIN_ID } from '../../src/domain/users.ts';
import { NO_JOB_EGRESS } from '../../src/domain/job-egress.ts';
import { keepTokenUse } from '../../src/engine/checkpoints.ts';
import { eventsOf, running, start, stopGitProxies } from '../support/git-proxy.ts';
import { rawRequest } from '../support/http.ts';

const PROMPT = 'the prompt text of the job';
const ANSWER = 'the answer text of the model';
const SESSION = 'ses_proxy1';

let fake: Server | undefined;
afterEach(async () => { await stopGitProxies(); await new Promise((r) => (fake ? fake.close(r) : r(undefined))); fake = undefined; });

/** A fake OpenAI: each POST answers a Responses API stream; what it was sent is kept. */
async function fakeOpenAi() {
  const seen: { url: string; headers: IncomingHttpHeaders; body: string }[] = [];
  fake = createServer((req, res) => {
    let body = '';
    req.on('data', (d: Buffer) => { body += d.toString(); });
    req.on('end', () => {
      seen.push({ url: req.url ?? '', headers: req.headers, body });
      res.writeHead(200, { 'content-type': 'text/event-stream', 'x-request-id': 'req_fake' });
      const ev = (d: Record<string, unknown> & { type: string }) => res.write(`event: ${d.type}\ndata: ${JSON.stringify(d)}\n\n`);
      ev({ type: 'response.output_text.delta', delta: ANSWER });
      ev({ type: 'response.completed', response: { id: 'resp_1', object: 'response', model: 'gpt-5.5-2026-11-01', status: 'completed',
        output: [{ type: 'message', content: [{ type: 'output_text', text: ANSWER }] }], usage: { input_tokens: 100, input_tokens_details: { cached_tokens: 40 }, output_tokens: 20 } } });
      res.end();
    });
  });
  await new Promise<void>((r) => fake!.listen(0, '127.0.0.1', r));
  return { port: (fake.address() as AddressInfo).port, seen };
}

async function atWork(o: { on: boolean; listed?: boolean }) {
  const upstream = await fakeOpenAi();
  const t = await start({ executor: 'opencode', modelUpstream: () => `http://127.0.0.1:${upstream.port}` });
  const store = t.app.user(ADMIN_ID).store;
  if (o.on) store.settings.setUsageEvents({ off: [], retentionDays: 90, receiver: [], proxy: ['opencode'] });
  store.settings.setJobEgress({ ...NO_JOB_EGRESS, hosts: o.listed === false ? [] : [`127.0.0.1:${upstream.port}`] });
  const r = await running(t, 'octo/tools', await t.app.pull({}, { executor: 'opencode', repo: 'octo/tools' }, ADMIN_ID));
  const token = readFileSync(join(t.root, r.env.HOPPER_TOKEN_FILE!), 'utf8').trim();
  const call = (headers: Record<string, string> = {}) => fetch(`${new URL('/job/model', r.env.HOPPER_URL).toString()}/openai/v1/responses`, {
    method: 'POST', body: JSON.stringify({ model: 'gpt-5.5', stream: true, input: [{ role: 'user', content: PROMPT }] }),
    headers: { 'content-type': 'application/json', authorization: 'Bearer sk-test-key', 'x-hopper-job-token': token, 'x-opencode-session': SESSION, ...headers },
  });
  return { t, r, store, call, upstream, token };
}

describe('the model proxy', () => {
  it('is off by default: the job gets no proxy URL, the route refuses, and nothing is kept', async () => {
    const { t, r, store, call, upstream } = await atWork({ on: false });
    expect(r.env.HOPPER_MODEL_PROXY_URL).toBeUndefined();
    expect(r.env.HOPPER_MODEL_PROXY_HARNESSES).toBeUndefined();
    const res = await call();
    expect(res.status).toBe(403);
    expect(await res.text()).toMatch(/model proxy is off/);
    expect(upstream.seen).toEqual([]);
    expect(store.usageEvents.list({ jobId: r.job.id })).toEqual([]);
    expect(eventsOf(t.app, 'job.egress_denied')).toEqual([]);
  });

  it('on for opencode: passes the call on with its own sign-in, streams the answer back, and keeps the call with the served model', async () => {
    const { r, store, call, upstream } = await atWork({ on: true });
    expect(r.env.HOPPER_MODEL_PROXY_URL).toBe(new URL('/job/model', r.env.HOPPER_URL).toString());
    expect(r.env.HOPPER_MODEL_PROXY_HARNESSES).toBe('opencode');
    const res = await call();
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toBe('text/event-stream');
    const text = await res.text();
    expect(text).toContain(ANSWER);
    expect(text).toContain('response.completed');
    // The provider got the harness's own sign-in and body, at its own path, and never the job's token.
    expect(upstream.seen).toHaveLength(1);
    expect(upstream.seen[0]!.url).toBe('/v1/responses');
    expect(upstream.seen[0]!.headers.authorization).toBe('Bearer sk-test-key');
    expect(upstream.seen[0]!.headers['x-hopper-job-token']).toBeUndefined();
    expect(JSON.parse(upstream.seen[0]!.body)).toMatchObject({ model: 'gpt-5.5', input: [{ content: PROMPT }] });
    const events = await waitEvents(() => store.usageEvents.list({ jobId: r.job.id }));
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ id: 'resp_1', session: SESSION, harness: 'opencode', source: 'proxy', provider: 'openai', model: 'gpt-5.5-2026-11-01', input: 60, output: 20, cacheRead: 40 });
    // Acceptance: no event row holds the text of a prompt or an answer.
    expect(JSON.stringify(events)).not.toContain(PROMPT);
    expect(JSON.stringify(events)).not.toContain(ANSWER);
    expect(JSON.stringify(events)).not.toContain('sk-test-key');
    // Issue #3319 part 3: one `job` agent-call record of the call, linked to its usage event, with its prompt and answer.
    const calls = await waitEvents(() => store.agentCalls.list({ jobId: r.job.id, subsystem: 'model-proxy' }).filter((c) => c.outcome !== 'started'));
    expect(calls).toHaveLength(1);
    expect(calls[0]).toMatchObject({
      class: 'job', outcome: 'answered', caller: { subsystem: 'model-proxy', actor: { kind: 'agent', id: r.job.id } },
      callee: { harness: 'opencode', provider: 'openai', requestedModel: 'gpt-5.5', model: 'gpt-5.5-2026-11-01' }, scope: { jobId: r.job.id, repo: 'octo/tools' },
      use: { input: 60, output: 20, cacheRead: 40, cacheWrite: 0 }, usageEvents: [{ jobId: r.job.id, session: SESSION, id: 'resp_1' }],
    });
    const dialogue = gunzipSync(store.agentCalls.dialogue(calls[0]!.id)!).toString('utf8');
    expect(dialogue).toContain(PROMPT);
    expect(dialogue).toContain(ANSWER);
    expect(dialogue).not.toContain('sk-test-key');
  });

  it('a print turn whose calls the proxy kept adds no events of its own: the same calls, read twice', async () => {
    const { r, store, call } = await atWork({ on: true });
    const first = new Date(Date.now() - 1000).toISOString();
    expect((await call()).status).toBe(200);
    await waitEvents(() => store.usageEvents.list({ jobId: r.job.id }));
    const job = store.jobs.get(r.job.id)!;
    const use = { models: [{ model: 'gpt-5.5', input: 60, output: 20, cacheRead: 40, cacheWrite: 0, turns: 1 }], first, last: new Date().toISOString(),
      calls: [{ id: `${SESSION}@${first}:0`, at: first, model: 'gpt-5.5', input: 60, output: 20, cacheRead: 40, cacheWrite: 0 }] };
    keepTokenUse({ store, clock: { now: () => new Date() } }, job, SESSION, use, 'opencode');
    expect(store.usageEvents.list({ jobId: r.job.id }).map((e) => e.source)).toEqual(['proxy']);
    // The token ledger stays the answer's rollup.
    expect(store.tokenLedger.list({ jobId: r.job.id })).toHaveLength(1);
  });

  it('refuses a provider host off the job\'s egress allowlist, and records it on the job once', async () => {
    const { t, r, store, call, upstream } = await atWork({ on: true, listed: false });
    const res = await call();
    expect(res.status).toBe(403);
    expect(await res.text()).toMatch(/not on the egress allowlist of job/);
    expect((await call()).status).toBe(403);
    expect(upstream.seen).toEqual([]);
    expect(eventsOf(t.app, 'job.egress_denied').map((e) => e.data)).toEqual([{ host: '127.0.0.1', port: upstream.port, repo: 'octo/tools', reason: 'not_listed' }]);
    expect(store.usageEvents.list({ jobId: r.job.id })).toEqual([]);
  });

  it('carries an API key only, a token of a job at work only, behind the Host guard', async () => {
    const { r, call, upstream, token } = await atWork({ on: true });
    const subscription = await call({ authorization: 'Bearer eyJhbGciOi.x.y' });
    expect(subscription.status).toBe(403);
    expect(await subscription.text()).toMatch(/never a ChatGPT sign-in/);
    expect((await call({ 'x-hopper-job-token': 'not-a-token' })).status).toBe(401);
    const base = new URL(r.env.HOPPER_URL!).origin;
    const misdirected = await rawRequest(base, { method: 'POST', path: '/job/model/openai/v1/responses', body: '{}', headers: { host: 'evil.example', 'content-type': 'application/json', 'x-hopper-job-token': token, authorization: 'Bearer sk-x' } });
    expect(misdirected.status).toBe(421);
    expect((await call({ 'x-hopper-job-token': token })).status).toBe(200);
    const other = await fetch(`${new URL('/job/model', r.env.HOPPER_URL).toString()}/other/v1/x`, { method: 'POST', headers: { 'x-hopper-job-token': token }, body: '{}' });
    expect(other.status).toBe(404);
    expect(upstream.seen).toHaveLength(1);
  });
});

/** The events once the proxy kept them: it keeps a call after its answer ends. */
async function waitEvents<T>(read: () => T[]): Promise<T[]> {
  for (let i = 0; i < 100; i += 1) { const got = read(); if (got.length > 0) return got; await new Promise((r) => setTimeout(r, 20)); }
  return read();
}
