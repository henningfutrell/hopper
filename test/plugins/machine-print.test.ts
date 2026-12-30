// The hopper's own print runs on a machine (issue #3544): the TL;DR, the fences, triage and model reviews run claude where
// a Claude account is signed in, picked as for a level that names none, never in the hopper's own process by default.
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import type { MachineSnapshot } from '../../src/domain/types.ts';
import type { ClaudePrintOptions, claudePrint } from '../../src/plugins/claude-print.ts';
import { createMachinePrint } from '../../src/plugins/machine-print.ts';
import { createHaikuWriter } from '../../src/tldr/haiku.ts';

const schema = z.object({ tldr: z.string() });
const options: ClaudePrintOptions = { bin: 'claude', model: 'haiku', cwd: '/', timeoutMs: 1000, jsonSchema: {} };
const machine = (id: string, more: Partial<MachineSnapshot> = {}): MachineSnapshot => ({ id, label: id, maxLanes: 1, online: true, executors: [], ...more }) as MachineSnapshot;

function runner(machines: MachineSnapshot[], escalationMachine?: string) {
  const runs: ClaudePrintOptions[] = [];
  const print = (async (o: ClaudePrintOptions) => { runs.push(o); return { tldr: 'short' }; }) as typeof claudePrint;
  const run = createMachinePrint({
    machines: async () => machines, escalationMachine: () => escalationMachine, client: () => undefined,
    sshAuth: () => { throw new Error('no ssh in this test'); }, sshControlDir: join(mkdtempSync(join(tmpdir(), 'mp-')), 'ssh'), print,
  });
  return { runs, run };
}

describe('the hopper\'s own print runs (issue #3544)', () => {
  it('runs claude through the ssh connection of the only machine that can run it', async () => {
    const { runs, run } = runner([machine('box', { ssh: 'box.example' }), machine('cage', { containerImage: 'img' } as Partial<MachineSnapshot>)]);
    expect(await run(options, schema, 'p', new AbortController().signal)).toEqual({ tldr: 'short' });
    expect(runs).toHaveLength(1);
    expect(runs[0]!.wrap).toBeTypeOf('function');
  });

  it('runs claude here on this machine', async () => {
    const { runs, run } = runner([machine('local')]);
    expect(await run(options, schema, 'p', new AbortController().signal)).toEqual({ tldr: 'short' });
    expect(runs[0]!.wrap).toBeUndefined();
  });

  it('takes the default escalation machine when several can run claude', async () => {
    const { runs, run } = runner([machine('local'), machine('box', { ssh: 'box.example' })], 'box');
    await run(options, schema, 'p', new AbortController().signal);
    expect(runs[0]!.wrap).toBeTypeOf('function');
  });

  it('says why when no machine can run claude, and starts none', async () => {
    const { runs, run } = runner([machine('box', { ssh: 'box.example', online: false })]);
    const r = await run(options, schema, 'p', new AbortController().signal);
    expect(r).toEqual({ error: expect.stringContaining('no machine runs claude for the hopper\'s own calls') });
    expect(runs).toHaveLength(0);
  });

  it('a client target that is not dialled in is an error, not a run here', async () => {
    const { runs, run } = runner([machine('laptop', { client: { key: 'k' } } as unknown as Partial<MachineSnapshot>)]);
    expect(await run(options, schema, 'p', new AbortController().signal)).toEqual({ error: 'machine laptop: client laptop is not dialled in' });
    expect(runs).toHaveLength(0);
  });

  it('the TL;DR writer runs through it', async () => {
    const { runs, run } = runner([machine('box', { ssh: 'box.example' })]);
    const write = createHaikuWriter({ cwd: '/', print: run });
    expect(await write('a long card', new AbortController().signal)).toEqual({ text: 'short' });
    expect(runs[0]!.wrap).toBeTypeOf('function');
  });
});
