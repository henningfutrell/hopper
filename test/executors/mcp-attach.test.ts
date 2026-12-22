// Issue #3456: the registry servers attached to a job, given to each agent CLI for the one run, beside the servers the
// agent has already; the machine's own config is never edited. An agent the hopper cannot give one runs without it.
import { describe, expect, it } from 'vitest';
import { attachedMcp } from '../../src/executors/mcp-attach.ts';

const PATH = '/w/s/credentials/hopper/mcp-attach/.mcp.json';
const RELAY = 'http://hopper.test/job/mcp/far';
const envWith = (servers: unknown[]) => ({ HOPPER_MCP_ATTACH: PATH, HOPPER_MCP_ATTACH_SERVERS: JSON.stringify(servers) });
const FS = { name: 'fs', type: 'stdio', command: 'mcp-fs', args: ['--root', 'a "b"'] };
const DOCS = { name: 'docs', type: 'http', url: 'https://mcp.example/docs' };
const FAR = { name: 'far', type: 'http', url: RELAY, relay: true };
const OLD = { name: 'old', type: 'sse', url: 'https://mcp.example/sse' };
const ALL = envWith([FS, DOCS, FAR, OLD]);

describe('attachedMcp', () => {
  it('is nothing with no server attached', () => {
    for (const agent of ['claude', 'codex', 'opencode', 'omp', 'cursor-agent'] as const) expect(attachedMcp(agent, {})).toBeUndefined();
  });

  it('claude takes the config file beside its own, never strict', () => {
    expect(attachedMcp('claude', ALL)).toEqual({ args: ['--mcp-config', PATH], env: {}, exec: [], given: ['fs', 'docs', 'far', 'old'], leftOut: [] });
  });

  it('codex takes each server as an override under a name of the hopper\'s; the relay\'s token from a variable; no SSE server', () => {
    const a = attachedMcp('codex', ALL)!;
    expect(a.args).toEqual([
      '-c', 'mcp_servers.hopper-fs={command="mcp-fs",args=["--root","a \\"b\\""]}',
      '-c', 'mcp_servers.hopper-docs={url="https://mcp.example/docs"}',
      '-c', `mcp_servers.hopper-far={url="${RELAY}",env_http_headers={"x-hopper-job-token"="HOPPER_MCP_TOKEN"}}`,
    ]);
    expect(a.exec[2]).toContain('HOPPER_MCP_TOKEN="$(cat "$HOPPER_TOKEN_FILE")"');
    expect(a.given).toEqual(['fs', 'docs', 'far']);
    expect(a.leftOut).toEqual([{ server: 'old', why: expect.stringContaining('SSE') }]);
    expect(attachedMcp('codex', envWith([FS]))!.exec).toEqual([]);
  });

  it('opencode takes them in its config text, over what the job\'s config says already', () => {
    const a = attachedMcp('opencode', ALL, JSON.stringify({ provider: { x: 1 }, mcp: { servers: { mine: { type: 'local', command: ['m'] } } } }))!;
    expect(JSON.parse(a.env.OPENCODE_CONFIG_CONTENT!)).toEqual({ provider: { x: 1 }, mcp: { servers: {
      mine: { type: 'local', command: ['m'] },
      fs: { type: 'local', command: ['mcp-fs', '--root', 'a "b"'] },
      docs: { type: 'remote', url: 'https://mcp.example/docs' },
      far: { type: 'remote', url: RELAY, headers: { 'x-hopper-job-token': '{env:HOPPER_MCP_TOKEN}' }, oauth: false },
    } } });
    expect(a.leftOut.map((l) => l.server)).toEqual(['old']);
  });

  it('omp takes them as a plugin directory', () => {
    expect(attachedMcp('omp', ALL)).toMatchObject({ args: ['--plugin-dir=/w/s/credentials/hopper/mcp-attach'], given: ['fs', 'docs', 'far', 'old'], leftOut: [] });
  });

  it('cursor-agent gets none, and says why for each', () => {
    const a = attachedMcp('cursor-agent', envWith([FS, DOCS]))!;
    expect(a).toMatchObject({ args: [], env: {}, exec: [], given: [] });
    expect(a.leftOut).toEqual([{ server: 'fs', why: expect.stringContaining('cursor-agent') }, { server: 'docs', why: expect.stringContaining('cursor-agent') }]);
  });

  it('codex passes a launched server the variables its launcher reads, by name', () => {
    const graph = { name: 'graph', type: 'stdio', command: 'sh', args: ['-c', 'x'], env: ['HOPPER_MCP_ENV', 'HOPPER_SECRET'] };
    expect(attachedMcp('codex', envWith([graph]))!.args).toEqual(['-c', 'mcp_servers.hopper-graph={command="sh",args=["-c","x"],env_vars=["HOPPER_MCP_ENV","HOPPER_SECRET"]}']);
  });

  it('says what the hopper left out, beside what the CLI does not take, and with no server given too', () => {
    const left = { HOPPER_MCP_LEFT_OUT: JSON.stringify([{ server: 'graph', why: 'no vault here' }]) };
    expect(attachedMcp('claude', { ...envWith([FS]), ...left })).toMatchObject({ given: ['fs'], leftOut: [{ server: 'graph', why: 'no vault here' }] });
    expect(attachedMcp('codex', { ...envWith([OLD]), ...left })!.leftOut.map((l) => l.server)).toEqual(['graph', 'old']);
    expect(attachedMcp('claude', left)).toEqual({ args: [], env: {}, exec: [], given: [], leftOut: [{ server: 'graph', why: 'no vault here' }] });
  });
});
