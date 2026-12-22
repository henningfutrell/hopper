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
  writeFileSync(join(dir, 'token'), 'hpt_job-token\n');
});
afterAll(() => rmSync(dir, { recursive: true, force: true }));

async function turn(agent: PrintAgent, over: Record<string, string> = {}) {
  process.env.FAKE_AGENT_KIND = agent;
  const told: unknown[] = [];
  const job: Job = { id: `job-attach-${process.pid}`, spec: { executor: 'agent', payload: { prompt: 'Fix it', cwd: join(dir, 'work') }, machineId: HERE.id }, priority: 50, status: 'running', approved: false, createdAt: '', updatedAt: '', attempts: 1 };
  const servers = [{ name: 'fs', type: 'stdio', command: 'mcp-fs', args: [] }, { name: 'far', type: 'http', url: 'http://hopper.test/job/mcp/far', relay: true }];
  const ctx: ExecutionContext = {
    job, laneId: 'local/lane-1', machine: HERE, signal: new AbortController().signal, progress: () => undefined, saveState: () => undefined, workTree() {},
    mcpServers: (harness, given, leftOut) => { told.push({ harness, given, leftOut }); },
    credentials: async () => ({ HOPPER_TOKEN_FILE: join(dir, 'token'), HOPPER_MCP_ATTACH: join(dir, 'mcp-attach', '.mcp.json'), HOPPER_MCP_ATTACH_SERVERS: JSON.stringify(servers), ...over }),
  };
  const ex = createPrintAgentExecutor({ agent, name: agent, bin: join(import.meta.dirname, agent === 'cursor-agent' ? 'fake-cursor-agent.mjs' : 'fake-print-agent.mjs'), args: [], sshAuth: () => { throw new Error('no ssh in this test'); } });
  const out = await ex.run(ctx);
  if (over.HOPPER_MCP_FAIL_JOB) return { call: undefined as never, told, out };
  expect(out.kind).toBe('finished');
  const call = JSON.parse(readFileSync(join(dir, agent === 'cursor-agent' ? 'cursor-calls.jsonl' : 'agent-calls.jsonl'), 'utf8').trim().split('\n').at(-1)!) as { argv: string[]; mcpToken?: string; proxy: { config?: string } };
  expect(call.argv.join(' ')).not.toContain('hpt_job-token');
  return { call, told, out };
}

describe('a print-mode turn with attached servers', () => {
  it('claude: the config file, not strict', async () => {
    const { call, told } = await turn('claude');
    expect(call.argv).toEqual(expect.arrayContaining(['--mcp-config', join(dir, 'mcp-attach', '.mcp.json')]));
    expect(call.argv).not.toContain('--strict-mcp-config');
    expect(told).toEqual([{ harness: 'claude-code', given: ['fs', 'far'], leftOut: [] }]);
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
