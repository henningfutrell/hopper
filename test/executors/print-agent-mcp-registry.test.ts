// Issue #3176 part 7: a print-mode turn while the MCP registry is on for its job. Claude's only MCP config is the job's
// (its arguments: test/executors/mcp-config.test.ts; a real turn: test/adapters/print-agent-executors.test.ts). Another
// agent, which the hopper cannot hold to one MCP config, does not start: the turn fails before anything runs.
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { ExecutionContext } from '../../src/domain/ports.ts';
import type { Job, MachineSnapshot } from '../../src/domain/types.ts';
import { createPrintAgentExecutor } from '../../src/executors/index.ts';
import { useStandInHerdr } from '../support/stand-in-herdr.ts';

let dir: string;
beforeAll(() => { dir = mkdtempSync(join(tmpdir(), 'jh-mcp-registry-')); useStandInHerdr(dir); }); // omp runs only with herdr (issue #3477)
afterAll(() => rmSync(dir, { recursive: true, force: true }));

const HERE: MachineSnapshot = { id: 'local', label: 'here', maxLanes: 1, online: true, executors: ['agent'] };

function ctxWith(credentials: Record<string, string>): ExecutionContext {
  const job: Job = { id: 'job-mcp-1', spec: { executor: 'agent', payload: { prompt: 'Fix it', cwd: '/nowhere' }, machineId: HERE.id }, priority: 50, status: 'running', approved: false, createdAt: '', updatedAt: '', attempts: 1 };
  return { job, laneId: 'local/lane-1', machine: HERE, signal: new AbortController().signal, progress: () => undefined, saveState: () => undefined, workTree() {}, credentials: async () => credentials };
}

describe('a print-mode turn with the MCP registry on (issue #3176 part 7)', () => {
  for (const agent of ['codex', 'opencode', 'omp', 'cursor-agent'] as const) {
    it(`${agent} does not start`, async () => {
      const ex = createPrintAgentExecutor({ agent, name: agent, bin: '/bin/false', args: [], sshAuth: () => { throw new Error('no ssh in this test'); } });
      const out = await ex.run(ctxWith({ HOPPER_MCP_CONFIG: '/nowhere/hopper/mcp.json' }));
      expect(out).toEqual({ kind: 'failed', error: expect.stringContaining('MCP registry') });
    });
  }
});
