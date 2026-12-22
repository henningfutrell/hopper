// Issue #3456 part 3: the check of a stdio MCP server, the real script on this machine: the server is started, lists its
// tools and is stopped; a missing command, one that ends early and one that is not to be started are each said.
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { McpProbeSpec } from '../../src/domain/mcp-health.ts';
import type { MachineSnapshot } from '../../src/domain/types.ts';
import { probeMcpServer } from '../../src/executors/mcp-probe.ts';

const HERE: MachineSnapshot = { id: 'here', label: 'here', maxLanes: 1, online: true, executors: [] };
const SERVER = `
import { createInterface } from 'node:readline';
import { writeFileSync } from 'node:fs';
writeFileSync(process.env.STARTED, String(process.pid));
console.log('a line that is no message');
for await (const line of createInterface({ input: process.stdin })) {
  const m = JSON.parse(line);
  if (m.method === 'initialize') console.log(JSON.stringify({ jsonrpc: '2.0', id: m.id, result: { protocolVersion: '2025-06-18', capabilities: { tools: {} }, serverInfo: { name: 'f', version: '1' } } }));
  if (m.method === 'tools/list') console.log(JSON.stringify({ jsonrpc: '2.0', id: m.id, result: { tools: [{ name: process.env.TOOL }] } }));
}`;
let dir: string;
beforeAll(() => { dir = mkdtempSync(join(tmpdir(), 'mcp-probe-')); writeFileSync(join(dir, 'server.mjs'), SERVER); });
afterAll(() => rmSync(dir, { recursive: true, force: true }));

const probe = (spec: Partial<McpProbeSpec>, m = HERE) => probeMcpServer(
  { sshAuth: () => { throw new Error('no ssh here'); }, sshControlDir: dir, userEnv: {}, client: () => undefined }, m,
  { command: 'node', args: [join(dir, 'server.mjs')], env: { TOOL: 'explore', STARTED: join(dir, 'started') }, start: true, ...spec }, new AbortController().signal);
const left = () => readdirSync('/tmp').filter((n) => n.startsWith('hopper-mcp-check-'));

describe('probeMcpServer', () => {
  it('starts the server with its values, lists its tools and leaves nothing behind', async () => {
    const before = left();
    expect(await probe({})).toEqual({ node: expect.stringMatching(/^v\d+\./), command: true, tools: ['explore'] });
    expect(existsSync(join(dir, 'started'))).toBe(true);
    expect(left().filter((n) => !before.includes(n))).toEqual([]);
  }, 30_000);

  it('says a command that is not there', async () => {
    expect(await probe({ command: 'no-such-mcp-server' })).toEqual({ node: expect.any(String), command: false });
  }, 30_000);

  it('says why a server ended, with the end of what it printed', async () => {
    expect(await probe({ args: ['-e', 'console.error("no database here"); process.exit(3)'] })).toMatchObject({ command: true, error: 'it ended with exit code 3 before it listed its tools: no database here' });
  }, 30_000);

  it('does not start a server that is only looked at', async () => {
    const started = readFileSync(join(dir, 'started'), 'utf8');
    expect(await probe({ start: false })).toEqual({ node: expect.any(String), command: true });
    expect(readFileSync(join(dir, 'started'), 'utf8')).toBe(started);
  }, 30_000);

  it('is a problem, not a failure, when the machine is not reached', async () => {
    expect(await probe({}, { ...HERE, client: {} } as MachineSnapshot)).toEqual({ problem: 'its client is not dialled in' });
    expect(await probe({}, { ...HERE, ssh: 'x' })).toEqual({ problem: 'no ssh here' });
  });
});
