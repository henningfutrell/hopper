// Issue #3477: omp runs only on a machine that has herdr. The executor looks for herdr there before each turn; with none
// the job fails at once, omp is never started, and the error says what to install.
import { existsSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { ExecutionContext } from '../../src/domain/ports.ts';
import type { Job, MachineSnapshot } from '../../src/domain/types.ts';
import { createPrintAgentExecutor, type PrintAgent } from '../../src/executors/index.ts';
import { startTestClient, type TestClient } from '../support/client.ts';
import { mintToken } from '../../src/client/signature.ts';

const TOKEN = mintToken();
const HERE: MachineSnapshot = { id: 'local', label: 'here', maxLanes: 1, online: true, executors: ['omp'] };
const REFUSED = (machine: string) => `herdr is required: omp does not run on ${machine}, because herdr is not installed there. Install herdr on that machine (https://herdr.dev), or ask its user to install it, then run the job again.`;
const path = process.env.PATH;
let dir: string;
let client: TestClient | undefined;

/** An agent CLI that only leaves a mark that it ran. */
const bin = () => join(dir, 'agent');
const ran = (): boolean => existsSync(join(dir, 'ran'));

beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), 'jh-omp-herdr-'));
  mkdirSync(join(dir, 'bin'));
  mkdirSync(join(dir, 'work'));
  symlinkSync('/bin/sh', join(dir, 'bin', 'sh'));
  writeFileSync(bin(), `#!/bin/sh\n: >'${join(dir, 'ran')}'\n`, { mode: 0o755 });
});
afterAll(() => rmSync(dir, { recursive: true, force: true }));
// Only `sh` is on PATH: no herdr, whatever this machine has.
beforeEach(() => { process.env.PATH = join(dir, 'bin'); });
afterEach(async () => {
  process.env.PATH = path;
  await client?.stop();
  client = undefined;
  rmSync(join(homedir(), '.local', 'bin', 'herdr'), { force: true });
  rmSync(join(homedir(), '.local', 'share', 'hopper'), { recursive: true, force: true });
});

function ctxFor(machine: MachineSnapshot, state?: Record<string, unknown>): ExecutionContext {
  const job: Job = {
    id: `job-omp-${process.pid}`, spec: { executor: 'omp', payload: { prompt: 'p', cwd: join(dir, 'work') }, machineId: machine.id }, priority: 50, status: 'running', approved: false,
    createdAt: '', updatedAt: '', attempts: 1, ...(state ? { executorState: state } : {}),
  };
  return { job, laneId: 'l', machine, signal: new AbortController().signal, progress() {}, saveState() {}, workTree() {} };
}
const executor = (agent: PrintAgent = 'omp') => createPrintAgentExecutor({
  agent, name: agent, bin: bin(), args: [], sshAuth: () => { throw new Error('no ssh in this test'); },
  client: () => client?.transport(TOKEN),
});
const errorOf = async (agent: PrintAgent, m: MachineSnapshot): Promise<string> => {
  const out = await executor(agent).run(ctxFor(m));
  return out.kind === 'failed' ? out.error : out.kind;
};
const installAt = (...at: string[]) => {
  mkdirSync(join(homedir(), ...at), { recursive: true });
  writeFileSync(join(homedir(), ...at, 'herdr'), '#!/bin/sh\n', { mode: 0o755 });
};

describe('omp on a machine without herdr', () => {
  it('fails the job before omp starts, and says to install herdr', async () => {
    expect(await executor().run(ctxFor(HERE))).toEqual({ kind: 'failed', error: REFUSED('local') });
    expect(ran()).toBe(false);
  });

  it('does not resume a session there either', async () => {
    expect(await executor().resume!(ctxFor(HERE, { cwd: join(dir, 'work'), chatId: 's-1' }), 'Blue.')).toEqual({ kind: 'failed', error: REFUSED('local') });
  });

  it('is refused on a client target too, down its link', async () => {
    client = await startTestClient({ token: () => TOKEN, herdrBin: '/bin/false', session: 'hopper' });
    expect(await errorOf('omp', { ...HERE, id: 'studio', client: {}, home: dir })).toBe(REFUSED('studio'));
  });

  it('a machine that cannot be asked fails the job with that reason, not as one with no herdr', async () => {
    expect(await errorOf('omp', { ...HERE, id: 'studio', client: {}, home: dir })).toBe('omp on studio: client studio is not dialled in');
  });

  it('passes the check once herdr is in ~/.local/bin, or where the hopper installs its own', async () => {
    installAt('.local', 'bin');
    expect(await errorOf('omp', HERE)).not.toContain('herdr is required');
    rmSync(join(homedir(), '.local', 'bin', 'herdr'));
    expect(await errorOf('omp', HERE)).toBe(REFUSED('local'));
    installAt('.local', 'share', 'hopper', 'herdr', 'current');
    expect(await errorOf('omp', HERE)).not.toContain('herdr is required');
  });

  it('the other print-mode agents need no herdr (issue #3466)', async () => {
    for (const agent of ['codex', 'opencode', 'claude', 'cursor-agent'] as const) expect(await errorOf(agent, HERE), agent).not.toContain('herdr is required');
  });
});
