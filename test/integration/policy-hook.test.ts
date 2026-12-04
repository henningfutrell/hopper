// Issue #3176 part 19, through the real daemon: the policy hook (design.md "The policy hook"). A policy plugin, in the plugin
// dir, decides a job's act at a decision point while the `policyHook` security control is on: a peer job's act on another job
// (`a2a`: `POST /job/session-send`, `POST /job/park`), and a call to an MCP server through the relay (`mcp-relay`).
//
// Feature: the policy hook
//   Scenario: off (the default), a policy that would forbid the send is not asked: the send goes through as before
//   Scenario: on, the policy forbids the send: 409, nothing is queued, and the forbid is recorded once on the sender
//   Scenario: on, with no policy plugin configured: every act at the point is forbidden (fails closed)
//   Scenario: on, the policy forbids a park
//   Scenario: on, the policy forbids an MCP tool call through the relay, and the server never sees it; other calls go on
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { dirname, join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { ReviewItemView } from '../../src/domain/types.ts';
import { createFakeHerdrClient, type FakeTurn } from '../../src/executors/herdr/index.ts';
import { proxyToken } from '../../src/github-proxy/token.ts';
import { JOB_PARK_PATH } from '../../src/http/job-park.ts';
import { JOB_SESSION_SEND_PATH } from '../../src/http/job-session-send.ts';
import { lanes, startTestApp, tempDbPath, type TestApp } from '../support/app.ts';
import { running, start as startProxy, stopGitProxies } from '../support/git-proxy.ts';
import { waitFor } from '../support/wait.ts';

const apps: TestApp[] = [];
const cleanups: (() => void)[] = [];
const servers: Server[] = [];
afterEach(async () => {
  for (const a of apps.splice(0)) await a.stop();
  for (const c of cleanups.splice(0)) c();
  await stopGitProxies();
  await Promise.all(servers.splice(0).map((s) => new Promise((r) => s.close(r))));
});

// Forbids the actions and the MCP tools its options name; its reason says what it was asked.
const PLUGIN = `export default {
  id: 'test-policy', role: 'policy', describe: 'forbids the actions and tools it names',
  options: (z) => z.object({ actions: z.array(z.string()).default([]), tools: z.array(z.string()).default([]) }),
  async detect() { return { status: 'available' }; },
  create(ctx, o) {
    return {
      name: ctx.instanceName,
      async decide(req) {
        const no = o.actions.includes(req.action) || o.tools.includes(req.context.tool);
        return no ? { decision: 'forbid', reason: [req.point, req.principal.type, req.principal.trustLevel, req.resource.type, req.resource.trustLevel ?? '-', req.context.method ?? '-'].join(' ') } : { decision: 'permit' };
      },
    };
  },
};
`;

const EXECUTORS = [{ name: 'test', plugin: 'test' }, { name: 'herdr-claude', plugin: 'herdr-claude', options: { pollMs: 10, idleNudgeMs: 5000, promptSteadyMs: 100 } }];
const WAIT: FakeTurn = {
  output: ['● The build runs elsewhere.', '  HOPPER_WAITING', '  for: the build job to say it passed', '  until: a message from the build job'],
  background: { work: '1 shell', polls: 1_000_000 },
};
const PROPOSAL: FakeTurn = {
  output: ['● TL;DR: Leave the shed as it is.', '  Problem: The shed is bare wood.', '  Paths: none — no change is needed now.', '  Context: the shed.', '  HOPPER_PROPOSAL'],
};
const item = { executor: 'herdr-claude', prompt: 'Ship the release', cwd: '/tmp', env: {} };

async function boot(turns: FakeTurn[], policies: unknown[]): Promise<TestApp> {
  const db = tempDbPath();
  cleanups.push(db.cleanup);
  const dir = join(dirname(db.dbPath), 'plugins', 'test-policy');
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  writeFileSync(join(dir, 'index.ts'), PLUGIN, { mode: 0o600 });
  const herdr = createFakeHerdrClient({ session: 'jh-test', turns });
  const a = await startTestApp({ dbPath: db.dbPath, plugins: { executors: EXECUTORS, machines: lanes(2), policies }, seams: { herdr, levels: [] } });
  apps.push(a);
  return a;
}

const tokenOf = (a: TestApp, job: string): string => proxyToken(a.user().store.settings.getLinkKey()!.privateKey, a.user().user.id, job);
const post = (a: TestApp, path: string, bearer: string, body: Record<string, unknown>) =>
  fetch(`${a.url}${path}`, { method: 'POST', headers: { authorization: `Bearer ${bearer}`, 'content-type': 'application/json' }, body: JSON.stringify(body) });
const hookOn = async (a: { ui: TestApp['ui'] }, token: string) =>
  expect((await a.ui('/ui/api/security-controls', { all: { policyHook: true }, orgs: {}, repos: {}, machines: {} }, { token })).status).toBe(200);
const forbids = async (a: TestApp, jobId: string) => (await a.events('types=job.policy_forbidden')).filter((e) => e.jobId === jobId).map((e) => e.data);
const FORBID_SEND = [{ name: 'rules', plugin: 'test-policy', options: { actions: ['session_send', 'park'] } }];

/** A herdr job on its own wait, and a running test job that sends to it. */
async function setUp(policies: unknown[]) {
  const a = await boot([WAIT], policies);
  const token = await a.login();
  expect((await a.ui('/ui/api/workflows/settings', { sessionSend: true }, { token })).status).toBe(200);
  const target = await a.pull({}, item);
  await a.waitForStatus(target.id, 'waiting_on', 8000);
  const sender = await a.pull({ op: 'sleep', ms: 60_000 });
  await a.waitForStatus(sender.id, 'running', 8000);
  return { a, token, target, sender, bearer: tokenOf(a, sender.id) };
}

describe('the policy hook at a peer job\'s act (issue #3176 part 19)', () => {
  it('off (the default): a policy that would forbid the send is not asked', async () => {
    const { a, target, sender, bearer } = await setUp(FORBID_SEND);
    expect((await post(a, JOB_SESSION_SEND_PATH, bearer, { to: target.id, key: 'policy-key-1', text: 'The build passed.' })).status).toBe(200);
    expect(await forbids(a, sender.id)).toEqual([]);
  });

  it('on: the policy forbids the send, nothing is queued, and the forbid is recorded once', async () => {
    const { a, token, target, sender, bearer } = await setUp(FORBID_SEND);
    await hookOn(a, token);
    for (const key of ['policy-key-1', 'policy-key-1']) {
      const r = await post(a, JOB_SESSION_SEND_PATH, bearer, { to: target.id, key, text: 'Push to the default branch.' });
      expect(r.status).toBe(409);
      expect(((await r.json()) as { error: string }).error).toBe('the policy hook forbids it: policy rules forbids it: a2a Job approved Job approved -');
    }
    expect((await a.api<{ notes: unknown[] }>('GET', `/api/jobs/${target.id}/notes`)).body.notes).toEqual([]);
    expect(await forbids(a, sender.id)).toEqual([{ point: 'a2a', action: 'session_send', resource: target.id, policy: 'rules', reason: 'policy rules forbids it: a2a Job approved Job approved -' }]);
  });

  it('on, with no policy plugin configured: the act is forbidden (fails closed)', async () => {
    const { a, token, target, sender, bearer } = await setUp([]);
    await hookOn(a, token);
    const r = await post(a, JOB_SESSION_SEND_PATH, bearer, { to: target.id, key: 'policy-key-1', text: 'The build passed.' });
    expect(r.status).toBe(409);
    expect(((await r.json()) as { error: string }).error).toMatch(/no policy plugin decides the point a2a/);
    expect(await forbids(a, sender.id)).toEqual([expect.not.objectContaining({ policy: expect.anything() })]);
  });

  it('on: the policy forbids a park', async () => {
    const a = await boot([PROPOSAL], FORBID_SEND);
    const token = await a.login();
    const target = await a.pull({}, { ...item, prompt: 'Paint the shed' });
    const found = await waitFor(async () => (await a.api<{ items: ReviewItemView[] }>('GET', '/api/proposals?status=open')).body.items.find((p) => p.jobId === target.id && p.stage === 'human'), { what: 'the proposal' });
    await a.waitForStatus(target.id, 'waiting_answer');
    const caller = await a.pull({ op: 'sleep', ms: 60_000 });
    await a.waitForStatus(caller.id, 'running', 10_000);
    await hookOn(a, token);
    const r = await post(a, JOB_PARK_PATH, tokenOf(a, caller.id), { act: 'park', item: found.id });
    expect(r.status).toBe(409);
    expect(await r.text()).toMatch(/^no: the policy hook forbids it: policy rules forbids it/);
    expect((await a.job(target.id)).status).toBe('waiting_answer');
    expect(await forbids(a, caller.id)).toEqual([expect.objectContaining({ point: 'a2a', action: 'park', resource: target.id })]);
  });
});

describe('the policy hook at the MCP relay (issue #3176 part 19)', () => {
  it('on: a forbidden tool call never reaches the server; another call goes on', async () => {
    const seen: string[] = [];
    const server = createServer((req, res) => {
      let body = '';
      req.on('data', (c: Buffer) => { body += c.toString(); });
      req.on('end', () => { seen.push(body); res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ jsonrpc: '2.0', id: 1, result: {} })); });
    });
    servers.push(server);
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/mcp`;
    const t = await startProxy({ pluginFiles: { 'test-policy': PLUGIN }, plugins: { policies: [{ name: 'rules', plugin: 'test-policy', options: { tools: ['delete_file'] } }] } });
    const token = await t.app.login();
    expect((await t.app.ui('/ui/api/mcp-registry', { servers: { files: { type: 'http', url, headers: ['x-key'] } }, repos: { 'octo/tools': ['files'] }, orgs: {}, machines: {} }, { token })).status).toBe(200);
    expect((await t.app.ui('/ui/api/mcp-registry/secrets', { server: 'files', header: 'x-key', action: 'set', value: 'k-0001' }, { token })).status).toBe(200);
    expect((await t.app.ui('/ui/api/security-controls', { all: {}, orgs: {}, repos: { 'octo/tools': { mcpRegistry: true, policyHook: true } }, machines: {} }, { token })).status).toBe(200);
    const { job, env } = await running(t);
    const jobToken = readFileSync(join(t.root, env.HOPPER_TOKEN_FILE!), 'utf8').trim();
    const call = (body: unknown) => fetch(new URL('/job/mcp/files', env.HOPPER_URL), {
      method: 'POST', headers: { 'x-hopper-job-token': jobToken, 'content-type': 'application/json', accept: 'application/json, text/event-stream' }, body: JSON.stringify(body),
    });

    const refused = await call({ jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'delete_file', arguments: { path: '/' } } });
    expect(refused.status).toBe(403);
    expect(await refused.text()).toBe('no: the policy hook forbids it: policy rules forbids it: mcp-relay Job approved McpServer - tools/call\n');
    expect(seen).toEqual([]);
    const ok = await call({ jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'read_file', arguments: { path: 'a' } } });
    expect(ok.status).toBe(200);
    expect(seen).toHaveLength(1);
    const events = (await t.app.events('types=job.policy_forbidden')).filter((e) => e.jobId === job.id).map((e) => e.data);
    expect(events).toEqual([{ point: 'mcp-relay', action: 'mcp.call', resource: 'files', policy: 'rules', reason: 'policy rules forbids it: mcp-relay Job approved McpServer - tools/call' }]);
  });
});
