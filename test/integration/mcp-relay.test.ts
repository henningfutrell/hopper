// Issue #3176 part 15, through the real daemon and its HTTP server: a Streamable HTTP server of the MCP registry that needs
// secrets (headers). An admin names the headers in the registry and sets each value as a system secret; the job's agent
// reaches the server through the hopper's relay (`/job/mcp/<server>`) with the job's proxy token, and the hopper adds the
// headers. The job never holds a secret.
//
// Feature: a registry server's secrets stay with the hopper
//   Scenario: an admin sets a header's secret; a job's call through the relay reaches the server with it
//   Scenario: the relay refuses a token that is no job's, work the registry is off for, a server not allowed, a secret not set
//   Scenario: a header the relay sets itself is refused at save; a header taken out of the registry drops its secret
import { readFileSync } from 'node:fs';
import { createServer, type IncomingHttpHeaders, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { running, start, stopGitProxies } from '../support/git-proxy.ts';

const SECRET = 'Bearer s3cret-value-9f2c';
const servers: Server[] = [];
afterEach(async () => {
  await stopGitProxies();
  await Promise.all(servers.splice(0).map((s) => new Promise((r) => s.close(r))));
});

/** A Streamable HTTP MCP server on loopback: each request seen, `initialize` answered JSON with a session id. */
async function remote(): Promise<{ url: string; seen: { method: string; headers: IncomingHttpHeaders; body: string }[] }> {
  const seen: { method: string; headers: IncomingHttpHeaders; body: string }[] = [];
  const server = createServer((req, res) => {
    let body = '';
    req.on('data', (c: Buffer) => { body += c.toString(); });
    req.on('end', () => {
      seen.push({ method: req.method ?? '', headers: req.headers, body });
      if (req.method !== 'POST') { res.writeHead(req.method === 'DELETE' ? 200 : 405).end(); return; }
      const m = JSON.parse(body) as { id: number };
      res.writeHead(200, { 'content-type': 'application/json', 'mcp-session-id': 'session-7', 'set-cookie': 'a=b' })
        .end(JSON.stringify({ jsonrpc: '2.0', id: m.id, result: { protocolVersion: '2025-06-18', capabilities: {}, serverInfo: { name: 'tickets', version: '1' } } }));
    });
  });
  servers.push(server);
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  return { url: `http://127.0.0.1:${(server.address() as AddressInfo).port}/mcp`, seen };
}

/** The hopper with the registry's `tickets` server (needs `authorization`) allowed for octo/tools, the registry `on` there. */
async function relayed(on = true) {
  const t = await start();
  const r = await remote();
  const token = await t.app.login();
  const registry = { servers: { tickets: { type: 'http', url: r.url, headers: ['Authorization'] }, other: { type: 'http', url: r.url, headers: ['x-key'] } }, repos: { 'octo/tools': ['tickets'] }, orgs: {}, machines: {} };
  expect((await t.app.ui('/ui/api/mcp-registry', registry, { token })).status).toBe(200);
  expect((await t.app.ui('/ui/api/security-controls', { all: {}, orgs: {}, repos: { 'octo/tools': { mcpRegistry: on } }, machines: {} }, { token })).status).toBe(200);
  const job = await running(t);
  const jobToken = readFileSync(join(t.root, job.env.HOPPER_TOKEN_FILE!), 'utf8').trim();
  const call = (server: string, o: { method?: string; token?: string; body?: unknown; headers?: Record<string, string> } = {}) => fetch(new URL(`/job/mcp/${server}`, job.env.HOPPER_URL), {
    method: o.method ?? 'POST', redirect: 'manual',
    headers: { 'x-hopper-job-token': o.token ?? jobToken, 'content-type': 'application/json', accept: 'application/json, text/event-stream', ...o.headers },
    ...(o.method === 'DELETE' || o.method === 'GET' ? {} : { body: JSON.stringify(o.body ?? { jsonrpc: '2.0', id: 1, method: 'initialize', params: {} }) }),
  });
  const secret = (body: unknown) => t.app.ui('/ui/api/mcp-registry/secrets', body, { token });
  const view = async () => (await t.app.api<{ secrets: Record<string, Record<string, { set: boolean }>> }>('GET', '/api/mcp-registry')).body;
  return { t, r, token, job, call, secret, view };
}

describe('a registry server\'s secrets stay with the hopper (issue #3176 part 15)', () => {
  it('adds the header\'s secret to a job\'s call through the relay, and the job\'s config holds only its token', async () => {
    const { r, job, call, secret, view, t } = await relayed();
    expect((await view()).secrets.tickets).toEqual({ authorization: { set: false } });
    const set = await secret({ server: 'tickets', header: 'Authorization', action: 'set', value: SECRET });
    expect(set.status).toBe(200);
    expect(JSON.stringify(set.body)).not.toContain('s3cret');
    expect((await view()).secrets.tickets!.authorization).toMatchObject({ set: true, last4: '9f2c' });

    const config = readFileSync(join(t.root, job.env.HOPPER_MCP_CONFIG!), 'utf8');
    expect(config).not.toContain('s3cret');
    expect(JSON.parse(config).mcpServers.tickets).toEqual({ type: 'http', url: `${job.env.HOPPER_URL!.replace(/\/$/, '')}/job/mcp/tickets`, headers: { 'x-hopper-job-token': expect.any(String) } });

    const res = await call('tickets', { headers: { authorization: 'Bearer from-the-job', 'mcp-protocol-version': '2025-06-18' } });
    expect(res.status).toBe(200);
    expect(res.headers.get('mcp-session-id')).toBe('session-7');
    expect(res.headers.get('set-cookie')).toBeNull();
    expect(((await res.json()) as { result: { serverInfo: { name: string } } }).result.serverInfo.name).toBe('tickets');
    const seen = r.seen[0]!;
    expect(seen.headers.authorization).toBe(SECRET);
    expect(seen.headers['x-hopper-job-token']).toBeUndefined();
    expect(seen.headers['mcp-protocol-version']).toBe('2025-06-18');
    expect(JSON.parse(seen.body)).toMatchObject({ method: 'initialize' });

    expect((await call('tickets', { method: 'DELETE', headers: { 'mcp-session-id': 'session-7' } })).status).toBe(200);
    expect(r.seen[1]).toMatchObject({ method: 'DELETE', headers: { 'mcp-session-id': 'session-7', authorization: SECRET } });
  }, 30_000);

  it('refuses a token that is no job\'s, a server not allowed, a secret not set, and work the registry is off for', async () => {
    const on = await relayed();
    expect((await on.call('tickets', { token: 'nope' })).status).toBe(401);
    expect((await on.call('tickets')).status).toBe(503);
    expect((await on.secret({ server: 'other', header: 'x-key', action: 'set', value: 'k-1234567890' })).status).toBe(200);
    expect((await on.call('other')).status).toBe(403);
    expect((await on.call('nope')).status).toBe(403);
    expect(on.r.seen).toEqual([]);
    await stopGitProxies();
    const off = await relayed(false);
    expect((await off.secret({ server: 'tickets', header: 'authorization', action: 'set', value: SECRET })).status).toBe(200);
    const res = await off.call('tickets');
    expect(res.status).toBe(409);
    expect(await res.text()).toContain('MCP registry is off');
    expect(off.r.seen).toEqual([]);
  }, 60_000);

  it('refuses at save a header the relay sets itself, or headers on an SSE server; drops a secret whose header is taken out', async () => {
    const { t, token, secret, view } = await relayed();
    const save = (servers: unknown) => t.app.ui('/ui/api/mcp-registry', { servers, orgs: {}, repos: {}, machines: {} }, { token });
    expect((await save({ a: { type: 'http', url: 'https://x.example', headers: ['Mcp-Session-Id'] } })).status).toBe(400);
    expect((await save({ a: { type: 'sse', url: 'https://x.example', headers: ['authorization'] } })).status).toBe(400);
    expect((await secret({ server: 'tickets', header: 'x-other', action: 'set', value: SECRET })).status).toBe(404);
    expect((await secret({ server: 'tickets', header: 'authorization', action: 'set', value: SECRET })).status).toBe(200);
    expect((await save({ tickets: { type: 'http', url: 'https://x.example' } })).status).toBe(200);
    expect((await save({ tickets: { type: 'http', url: 'https://x.example', headers: ['authorization'] } })).status).toBe(200);
    expect((await view()).secrets.tickets).toEqual({ authorization: { set: false } });
    expect((await secret({ server: 'tickets', header: 'authorization', action: 'set', value: SECRET })).status).toBe(200);
    expect((await secret({ server: 'tickets', header: 'authorization', action: 'remove' })).status).toBe(200);
    expect((await view()).secrets.tickets).toEqual({ authorization: { set: false } });
  }, 30_000);

  // Issue #3456: an attached server is given with the control off, so the relay takes its calls then too.
  it('takes a call to an attached server while the registry is off, and still refuses one out of scope', async () => {
    const { t, r, token, call, secret } = await relayed(false);
    const servers = { tickets: { type: 'http', url: r.url, headers: ['authorization'], attach: true }, other: { type: 'http', url: r.url, headers: ['x-key'], attach: true } };
    const saved = await t.app.ui<{ registry: { servers: unknown }; attached: string[] }>('/ui/api/mcp-registry', { servers, repos: { 'octo/tools': ['tickets'] }, orgs: {}, machines: {} }, { token });
    expect(saved.body.registry.servers).toEqual(servers);
    expect(saved.body.attached).toEqual([]);
    expect((await t.app.api<{ attached: string[] }>('GET', '/api/mcp-registry?repo=octo/tools')).body.attached).toEqual(['tickets']);
    expect((await secret({ server: 'tickets', header: 'authorization', action: 'set', value: SECRET })).status).toBe(200);
    expect((await call('tickets')).status).toBe(200);
    expect(r.seen[0]!.headers.authorization).toBe(SECRET);
    expect((await call('other')).status).toBe(403);
    expect((await call('nope')).status).toBe(409);
  }, 30_000);
});
