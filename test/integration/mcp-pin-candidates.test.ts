// Issue #3176 part 17, through the real daemon and its HTTP server: pins on first use. The pin gateway's records of a tool
// with no pin (`job.mcp_tool_refused`, part 14) are pin candidates, read with GET /api/mcp-registry/pin-candidates; an admin
// accepts them as the tools' pins through the UI session (POST /ui/api/mcp-registry/pins). A job never sets a pin.
//
// Feature: pins on first use are an admin's act
//   Scenario: a fresh hopper has no candidate
//   Scenario: the hash a job saw for a tool with no pin is a candidate; an admin accepts it, and it is the tool's pin
//   Scenario: a tool seen with two hashes is not accepted; a request with no session is refused
import { afterEach, describe, expect, it } from 'vitest';
import type { McpPinCandidate } from '../../src/domain/mcp-pin-candidates.ts';
import type { McpRegistrySettings } from '../../src/domain/mcp-registry.ts';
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

const A = 'a'.repeat(64), B = 'b'.repeat(64);
const candidatesOf = async (a: TestApp) => (await a.api<{ candidates: McpPinCandidate[] }>('GET', '/api/mcp-registry/pin-candidates')).body.candidates;
const saw = (a: TestApp, server: string, tool: string, hash: string, jobId: string) =>
  a.user().store.events.append({ type: 'job.mcp_tool_refused', jobId, data: { server, kind: 'left_out', tool, hash, repo: 'octo/tools' } });

describe('pins on first use (issue #3176 part 17)', () => {
  it('has no candidate on a fresh hopper', async () => {
    const a = await boot();
    expect(await candidatesOf(a)).toEqual([]);
  });

  it('lists the hash a job saw for a tool with no pin, and an admin accepts it as the tool\'s pin', async () => {
    const a = await boot();
    const token = await a.login();
    const servers = { fs: { type: 'stdio', command: 'mcp-fs', args: [] } };
    expect((await a.ui('/ui/api/mcp-registry', { servers, all: ['fs'] }, { token })).status).toBe(200);
    saw(a, 'fs', 'read', A, 'job-1');
    saw(a, 'fs', 'read', A, 'job-2');
    saw(a, 'fs', 'write', A, 'job-1');
    saw(a, 'fs', 'write', B, 'job-2');
    expect(await candidatesOf(a)).toEqual([
      { server: 'fs', tool: 'read', hashes: [{ hash: A, jobs: 2, firstAt: expect.any(String) }] },
      { server: 'fs', tool: 'write', hashes: [{ hash: A, jobs: 1, firstAt: expect.any(String) }, { hash: B, jobs: 1, firstAt: expect.any(String) }] },
    ]);
    expect((await a.ui('/ui/api/mcp-registry/pins', { server: 'fs', tools: ['write'] }, { token })).status).toBe(409);
    expect((await a.ui('/ui/api/mcp-registry/pins', { server: 'fs' })).status).toBeGreaterThanOrEqual(401);
    const accepted = await a.ui<{ accepted: string[]; registry: McpRegistrySettings }>('/ui/api/mcp-registry/pins', { server: 'fs' }, { token });
    expect(accepted.status).toBe(200);
    expect(accepted.body.accepted).toEqual(['read']);
    const registry = (await a.api<{ registry: McpRegistrySettings }>('GET', '/api/mcp-registry')).body.registry;
    expect(registry.servers.fs).toEqual({ type: 'stdio', command: 'mcp-fs', args: [], pins: { read: A } });
    expect((await candidatesOf(a)).map((c) => c.tool)).toEqual(['write']);
    expect((await a.events('types=mcp_registry.pins_accepted')).map((e) => e.data)).toEqual([expect.objectContaining({ server: 'fs', tools: ['read'] })]);
  });
});
