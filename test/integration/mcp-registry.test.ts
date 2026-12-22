// Issue #3176 part 7, through the real daemon and its HTTP server: the MCP registry, kept in the database and set through
// the UI session, read back with the servers a repository and a machine may use.
//
// Feature: MCP registry verification is configurable and off by default
//   Scenario: a fresh hopper has no server and no list, and the control is off
//   Scenario: an admin defines servers and allows them for all work, an org and a repository; the next read applies them
//   Scenario: a list that names a server the registry does not define, or a server with a bare variable or a header's value, is refused
import { afterEach, describe, expect, it } from 'vitest';
import { MCP_PRESETS } from '../../src/domain/mcp-presets.ts';
import type { McpAllowedFrom, McpRegistrySettings } from '../../src/domain/mcp-registry.ts';
import type { EffectiveSecurityControls } from '../../src/domain/security-controls.ts';
import { startTestApp, tempDbPath, type TestApp } from '../support/app.ts';

const apps: TestApp[] = [];
const cleanups: (() => void)[] = [];

async function boot(): Promise<TestApp> {
  const db = tempDbPath();
  cleanups.push(db.cleanup);
  const a = await startTestApp({ dbPath: db.dbPath });
  apps.push(a);
  return a;
}

afterEach(async () => {
  for (const a of apps.splice(0)) await a.stop();
  for (const c of cleanups.splice(0)) c();
});

type View = { registry: McpRegistrySettings; allowed: { servers: string[]; from: McpAllowedFrom } };
const read = async (a: TestApp, query = '') => (await a.api<View>('GET', `/api/mcp-registry${query}`)).body;
const SERVERS = { docs: { type: 'http', url: 'https://mcp.example/docs' }, fs: { type: 'stdio', command: 'mcp-fs', args: ['--read-only'] } };

describe('the MCP registry (issue #3176 part 7)', () => {
  it('has no server and no list on a fresh hopper, and the control is off', async () => {
    const a = await boot();
    expect(await read(a, '?repo=octo/tools&machine=local')).toEqual({ registry: { servers: {}, orgs: {}, repos: {}, machines: {} }, allowed: { servers: [], from: 'unset' }, attached: [], presets: MCP_PRESETS, health: { settings: { everyMinutes: 15, onFailing: 'leave-out' }, checks: [] }, refreshes: [], secrets: {} });
    const controls = (await a.api<{ effective: EffectiveSecurityControls }>('GET', '/api/security-controls?repo=octo/tools')).body;
    expect(controls.effective.mcpRegistry).toEqual({ on: false, from: 'unset' });
  });

  it('is set by an admin, and the next read applies the most specific list', async () => {
    const a = await boot();
    const token = await a.login();
    const set = await a.ui<View>('/ui/api/mcp-registry', { servers: SERVERS, all: ['docs'], orgs: { Octo: ['fs', 'docs'] }, repos: { 'Octo/Tools': ['fs'] } }, { token });
    expect(set.status).toBe(200);
    expect(set.body.registry).toEqual({ servers: { ...SERVERS }, all: ['docs'], orgs: { octo: ['docs', 'fs'] }, repos: { 'octo/tools': ['fs'] }, machines: {} });
    expect(set.body.allowed).toEqual({ servers: ['docs'], from: 'all' });
    expect((await read(a, '?repo=octo/tools')).allowed).toEqual({ servers: ['fs'], from: 'repo' });
    expect((await read(a, '?repo=octo/site')).allowed).toEqual({ servers: ['docs', 'fs'], from: 'org' });
    expect((await read(a, '?repo=other/site')).allowed).toEqual({ servers: ['docs'], from: 'all' });
    const changes = await a.events('types=mcp_registry.changed');
    expect(changes.map((e) => e.data)).toEqual([expect.objectContaining({ servers: 2, all: true, orgs: 1, repos: 1, machines: 0 })]);
  });

  it('keeps a local server\'s tool pins (part 8), a Streamable HTTP server\'s (part 13) and an SSE server\'s (part 16)', async () => {
    const a = await boot();
    const token = await a.login();
    const pins = { read: 'b'.repeat(64) };
    const docs = { type: 'http', url: 'https://mcp.example/docs', pins }, tickets = { type: 'sse', url: 'https://mcp.example/sse', pins };
    const set = await a.ui<View>('/ui/api/mcp-registry', { servers: { fs: { type: 'stdio', command: 'mcp-fs', pins }, docs, tickets }, all: ['fs', 'docs'] }, { token });
    expect(set.status).toBe(200);
    expect((await read(a)).registry.servers).toEqual({ fs: { type: 'stdio', command: 'mcp-fs', args: [], pins }, docs, tickets });
  });

  it('refuses an unknown server in a list, a bare variable or a header value, and a bad URL; the registry stays as it was', async () => {
    const a = await boot();
    const token = await a.login();
    expect((await a.ui('/ui/api/mcp-registry', { servers: SERVERS, repos: { 'octo/tools': ['nope'] } }, { token })).status).toBe(400);
    expect((await a.ui('/ui/api/mcp-registry', { servers: { fs: { type: 'stdio', command: 'mcp-fs', args: [], env: { TOKEN: 'x' } } } }, { token })).status).toBe(400);
    expect((await a.ui('/ui/api/mcp-registry', { servers: { docs: { type: 'http', url: 'https://mcp.example', headers: { Authorization: 'x' } } } }, { token })).status).toBe(400);
    expect((await a.ui('/ui/api/mcp-registry', { servers: { docs: { type: 'http', url: 'file:///etc/passwd' } } }, { token })).status).toBe(400);
    expect((await a.ui('/ui/api/mcp-registry', { servers: { 'bad name': { type: 'http', url: 'https://mcp.example' } } }, { token })).status).toBe(400);
    expect((await a.ui('/ui/api/mcp-registry', { servers: { fs: { type: 'stdio', command: 'mcp-fs', pins: { read: 'not-a-hash' } } } }, { token })).status).toBe(400);
    expect((await a.ui('/ui/api/mcp-registry', { servers: { tickets: { type: 'sse', url: 'https://mcp.example', pins: { read: 'nope' } } } }, { token })).status).toBe(400);
    expect((await a.ui('/ui/api/mcp-registry', { servers: { docs: { type: 'http', url: 'https://mcp.example', pins: { read: 'nope' } } } }, { token })).status).toBe(400);
    expect((await read(a)).registry).toEqual({ servers: {}, orgs: {}, repos: {}, machines: {} });
  });
});
