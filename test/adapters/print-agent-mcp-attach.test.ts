// Issue #3456: a print-mode turn with registry servers attached to its job, through the real executor and stand-in CLIs:
// each CLI starts with them for this run, the job's token in no argument, and what it was given is told to the engine. An
// agent that takes none runs all the same.
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { ExecutionContext } from '../../src/domain/ports.ts';
import type { Job, MachineSnapshot } from '../../src/domain/types.ts';
import { createPrintAgentExecutor, type PrintAgent } from '../../src/executors/index.ts';
import { useStandInHerdr } from '../support/stand-in-herdr.ts';
import { useStandInPodman } from '../support/stand-in-podman.ts';

const HERE: MachineSnapshot = { id: 'local', label: 'here', maxLanes: 1, online: true, executors: ['agent'] };
let dir: string;
beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), 'jh-mcp-attach-'));
  mkdirSync(join(dir, 'work'));
  process.env.FAKE_AGENT_DIR = dir;
  process.env.FAKE_CURSOR_DIR = dir;
  process.env.FAKE_CURSOR_REPLY = process.env.FAKE_AGENT_REPLY = 'Done.\nHOPPER_DONE';
  useStandInPodman(dir);
  useStandInHerdr(dir); // omp runs only with herdr (issue #3477)
  writeFileSync(join(dir, 'token'), 'hpt_job-token\n');
});
afterAll(() => rmSync(dir, { recursive: true, force: true }));

async function turn(agent: PrintAgent, over: Record<string, string> = {}) {
  process.env.FAKE_AGENT_KIND = agent;
  const called: unknown[] = [];
  const told: unknown[] = [];
  const job: Job = { id: `job-attach-${process.pid}`, spec: { executor: 'agent', payload: { prompt: 'Fix it', cwd: join(dir, 'work') }, machineId: HERE.id }, priority: 50, status: 'running', approved: false, createdAt: '', updatedAt: '', attempts: 1 };
  const servers = [{ name: 'fs', type: 'stdio', command: 'mcp-fs', args: [] }, { name: 'far', type: 'http', url: 'http://hopper.test/job/mcp/far', relay: true }];
  const ctx: ExecutionContext = {
    job, laneId: 'local/lane-1', machine: HERE, signal: new AbortController().signal, progress: () => undefined, saveState: () => undefined, workTree() {},
    mcpServers: (harness, given, leftOut, only) => { told.push({ harness, given, leftOut, ...(only ? { only } : {}) }); },
    mcpTools: (tools) => { called.push(...tools); },
    credentials: async () => ({ HOPPER_TOKEN_FILE: join(dir, 'token'), HOPPER_MCP_ATTACH: join(dir, 'mcp-attach', '.mcp.json'), HOPPER_MCP_ATTACH_SERVERS: JSON.stringify(servers), ...over }),
  };
  const ex = createPrintAgentExecutor({ agent, name: agent, bin: join(import.meta.dirname, agent === 'cursor-agent' ? 'fake-cursor-agent.mjs' : 'fake-print-agent.mjs'), args: [], sshAuth: () => { throw new Error('no ssh in this test'); } });
  const out = await ex.run(ctx);
  if (over.HOPPER_MCP_FAIL_JOB || over.HOPPER_TEST_FAILS) return { call: undefined as never, told, called, out };
  expect(out.kind).toBe('finished');
  const call = JSON.parse(readFileSync(join(dir, agent === 'cursor-agent' ? 'cursor-calls.jsonl' : 'agent-calls.jsonl'), 'utf8').trim().split('\n').at(-1)!) as { argv: string[]; mcpToken?: string; proxy: { config?: string } };
  expect(call.argv.join(' ')).not.toContain('hpt_job-token');
  return { call, told, called, out };
}

describe('a print-mode turn with attached servers', () => {
  it('claude: the config file, not strict', async () => {
    const { call, told } = await turn('claude');
    expect(call.argv).toEqual(expect.arrayContaining(['--mcp-config', join(dir, 'mcp-attach', '.mcp.json')]));
    expect(call.argv).not.toContain('--strict-mcp-config');
    expect(told).toEqual([{ harness: 'claude-code', given: ['fs', 'far'], leftOut: [] }]);
  });

  it('claude: prints its events, and the tools it called are told; with no server it prints one result as before (part 5)', async () => {
    process.env.FAKE_AGENT_MCP_TOOLS = JSON.stringify(['mcp__fs__read', 'mcp__own__x']);
    try {
      const { call, called } = await turn('claude');
      expect(call.argv.slice(0, 4)).toEqual(['-p', '--output-format', 'stream-json', '--verbose']);
      expect(called).toEqual([{ server: 'fs', tool: 'read' }]);
      const bare = await turn('claude', { HOPPER_MCP_ATTACH: '', HOPPER_MCP_ATTACH_SERVERS: '' });
      expect(bare.call.argv.slice(0, 3)).toEqual(['-p', '--output-format', 'json']);
      expect([bare.told, bare.called]).toEqual([[], []]);
    } finally { delete process.env.FAKE_AGENT_MCP_TOOLS; }
  });

  it('claude: the CLI\'s own error and exit code pass through its events (part 5)', async () => {
    process.env.FAKE_AGENT_MODE = 'error';
    try { expect((await turn('claude', { HOPPER_TEST_FAILS: '1' })).out).toEqual({ kind: 'failed', error: expect.stringMatching(/exited 1 .*Invalid API key/) }); }
    finally { delete process.env.FAKE_AGENT_MODE; }
  });

  it('claude: with a control on, the registry\'s servers are told as its only ones (part 5)', async () => {
    const { told } = await turn('claude', { HOPPER_MCP_ATTACH: '', HOPPER_MCP_ATTACH_SERVERS: '', HOPPER_MCP_CONFIG: join(dir, 'mcp.json'), HOPPER_MCP_SERVERS: '["docs","fs"]' });
    expect(told).toEqual([{ harness: 'claude-code', given: ['docs', 'fs'], leftOut: [], only: true }]);
  });

  it('codex: tells the tools it called (part 5)', async () => {
    process.env.FAKE_AGENT_MCP_TOOLS = JSON.stringify([{ server: 'hopper-fs', tool: 'read' }]);
    try { expect((await turn('codex')).called).toEqual([{ server: 'fs', tool: 'read' }]); } finally { delete process.env.FAKE_AGENT_MCP_TOOLS; }
  });

  it('codex: per-run overrides, the job\'s token in a variable', async () => {
    const { call, told } = await turn('codex');
    expect(call.argv).toContain('mcp_servers.hopper-fs={command="mcp-fs",args=[]}');
    expect(call.mcpToken).toBe('hpt_job-token');
    expect(told).toEqual([{ harness: 'codex', given: ['fs', 'far'], leftOut: [] }]);
  });

  it('opencode: its config text', async () => {
    const { call } = await turn('opencode');
    expect(Object.keys(JSON.parse(call.proxy.config!).mcp.servers)).toEqual(['fs', 'far']);
    expect(call.mcpToken).toBe('hpt_job-token');
  });

  it('cursor-agent: runs without them, and says so', async () => {
    const { told } = await turn('cursor-agent');
    expect(told).toEqual([{ harness: 'cursor-agent', given: [], leftOut: [{ server: 'fs', why: expect.any(String) }, { server: 'far', why: expect.any(String) }] }]);
  });

  it('fails when a server fails its check and the setting says so (part 3)', async () => {
    const { out, told } = await turn('codex', { HOPPER_MCP_FAIL_JOB: 'the shared MCP server fs is not usable: gone' });
    expect(out).toEqual({ kind: 'failed', error: 'the shared MCP server fs is not usable: gone' });
    expect(told).toEqual([]);
  });
});
