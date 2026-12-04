// Issue #3164 part 12: an MCP-backed signal source, through the real daemon. An `mcp-signals` job source names a Streamable
// HTTP server of the user's MCP registry and one of its tools. At each sync the hopper calls that tool, with the arguments
// the source names and the server's header secrets, and keeps each item of its answer as a pending Signal, once per its id.
// A person approves its request card, and then one job is made of the approved text. A server with pins is called only when
// the tool's definition holds its pin.
import { createServer, type IncomingHttpHeaders, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { afterEach, describe, expect, it } from 'vitest';
import { z } from 'zod';
import type { IntakeOutcome } from '../../src/domain/intake.ts';
import type { IntakeSignal } from '../../src/domain/signals.ts';
import type { SourceStatus } from '../../src/domain/sources.ts';
import { lanes, startTestApp, tempDbPath, type TestApp } from '../support/app.ts';

let t: TestApp | undefined;
let cleanup: (() => void) | undefined;
const servers: Server[] = [];
afterEach(async () => {
  await t?.stop();
  t = undefined;
  cleanup?.();
  await Promise.all(servers.splice(0).map((s) => new Promise((r) => { s.closeAllConnections(); s.close(r); })));
});

const SECRET = 'Bearer mcp-s3cret-41aa';
const alert = { id: 'alarm-1', title: 'Checkout errors above 5%', body: 'The checkout service fails one call in twenty.', url: 'https://github.com/acme/shop/pull/12', labels: ['sev2'], repo: 'acme/shop' };

/** A Streamable HTTP MCP server on loopback, by the SDK, stateless: its tool `open_alerts` answers `answer`. */
async function remote(answer: () => unknown[]): Promise<{ url: string; calls: { team: string }[]; headers: IncomingHttpHeaders[] }> {
  const calls: { team: string }[] = [], headers: IncomingHttpHeaders[] = [];
  const server = createServer((req, res) => {
    headers.push(req.headers);
    let body = '';
    req.on('data', (c: Buffer) => { body += c.toString(); });
    req.on('end', () => {
      const mcp = new McpServer({ name: 'alerts', version: '1.0.0' });
      mcp.registerTool('open_alerts', { description: 'The open alerts of a team', inputSchema: { team: z.string() } }, (args) => {
        calls.push(args);
        return { content: [], structuredContent: { signals: answer() } };
      });
      const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
      res.on('close', () => { void transport.close(); void mcp.close(); });
      void mcp.connect(transport).then(() => transport.handleRequest(req, res, body ? JSON.parse(body) : undefined));
    });
  });
  servers.push(server);
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  return { url: `http://127.0.0.1:${(server.address() as AddressInfo).port}/mcp`, calls, headers };
}

async function boot(o: { pins?: Record<string, string>; type?: 'http' | 'sse' } = {}) {
  const r = await remote(() => [alert, { id: 'no-title' }]);
  const db = tempDbPath();
  cleanup = db.cleanup;
  const jobSources = [{ name: 'tickets', plugin: 'mcp-signals', options: { server: 'alerts', tool: 'open_alerts', arguments: { team: 'shop' }, executor: 'test', pollSeconds: 3600 } }];
  t = await startTestApp({ dbPath: db.dbPath, plugins: { machines: lanes(1), jobSources }, seams: { waitingRoom: 'wait' } });
  const a = t, token = await a.login();
  const server = o.type === 'sse' ? { type: 'sse', url: r.url } : { type: 'http', url: r.url, headers: ['Authorization'], ...(o.pins ? { pins: o.pins } : {}) };
  expect((await a.ui('/ui/api/mcp-registry', { servers: { alerts: server }, orgs: {}, repos: {}, machines: {} }, { token })).status).toBe(200);
  if (o.type !== 'sse') expect((await a.ui('/ui/api/mcp-registry/secrets', { server: 'alerts', header: 'Authorization', action: 'set', value: SECRET }, { token })).status).toBe(200);
  return { a, token, r };
}

const signals = async (a: TestApp) => (await a.api<{ signals: IntakeSignal[] }>('GET', '/api/waiting-room/signals')).body.signals;
const status = async (a: TestApp) => (await a.api<{ sources: SourceStatus[] }>('GET', '/api/sources')).body.sources.find((s) => s.name === 'tickets')!;

describe('an MCP-backed signal source (issue #3164 part 12)', () => {
  it('calls the tool with its arguments and the server\'s secrets; each item a pending Signal, once; a person\'s Approve makes one job', async () => {
    const { a, token, r } = await boot();
    const before = r.calls.length;
    await a.sync();
    expect(r.calls.slice(before)).toEqual([{ team: 'shop' }]);
    expect(r.headers.every((h) => h.authorization === SECRET)).toBe(true);

    await a.sync(); // the same answer again: no second Signal
    expect(r.calls).toHaveLength(before + 2);
    const kept = await signals(a);
    expect(kept).toHaveLength(1);
    expect(kept[0]).toMatchObject({
      key: 'mcp-signals:tickets:alarm-1', sourceType: 'mcp-signals', source: 'tickets', trust: 'pending', summary: alert.title,
      provenance: { author: 'mcp-signals:tickets' }, links: [{ kind: 'repo', ref: 'acme/shop' }, { kind: 'pull-request', ref: 'acme/shop#12' }],
    });
    const st = await status(a);
    expect(st).toMatchObject({ state: 'ok', kind: 'mcp-signals', detail: { server: 'alerts', tool: 'open_alerts', refused: ['item 2: title: Invalid input: expected string, received undefined'] } });
    expect(JSON.stringify(st)).not.toContain('s3cret');

    const card = ((st.detail.intake ?? []) as IntakeOutcome[]).find((c) => c.key === 'mcp-signals:tickets:alarm-1')!;
    expect(card).toMatchObject({ action: 'approve', group: 'request', request: { title: alert.title, body: alert.body } });
    expect((await a.ui('/ui/api/sources/tickets/intake', { kind: 'approve', keys: [card.key], hash: card.request!.hash }, { token })).body).toMatchObject({ done: [card.key] });
    await a.sync();
    const job = a.user().store.jobs.getBySourceKey(card.key)!;
    expect(job.source).toMatchObject({ kind: 'mcp-signals', source: 'tickets', origin: 'approved', repo: 'acme/shop' });
    await a.sync();
    expect(a.user().store.jobs.idsOfItem(card.key)).toHaveLength(1);
  }, 30_000);

  it('a pin the tool\'s definition does not hold: the tool is not called, and the source says why', async () => {
    const { a, r } = await boot({ pins: { open_alerts: 'f'.repeat(64) } });
    await a.sync();
    expect(r.calls).toEqual([]);
    expect(await signals(a)).toEqual([]);
    expect(await status(a)).toMatchObject({ state: 'error', lastError: expect.stringContaining('its pin') });
  }, 30_000);

  it('a server that is not a Streamable HTTP server of the registry is not called', async () => {
    const { a, r } = await boot({ type: 'sse' });
    await a.sync();
    expect(r.calls).toEqual([]);
    expect(await status(a)).toMatchObject({ state: 'error', lastError: expect.stringContaining('Streamable HTTP') });
  }, 30_000);
});
