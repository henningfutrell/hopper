import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { MachineSnapshot } from '../../src/domain/types.ts';
import { askModels } from '../../src/executors/model-offers.ts';
import { chosenModel, launchModelOf } from '../../src/domain/model-settings.ts';
import plugin from '../../src/plugins/executor/herdr-omp/index.ts';

let dir: string | undefined;
afterEach(() => { if (dir) rmSync(dir, { recursive: true, force: true }); dir = undefined; });

describe('herdr-omp model offers', () => {
  it('asks omp models ls --json live, never Claude, and honors the omp model setting', async () => {
    dir = mkdtempSync(join(tmpdir(), 'hopper-herdr-omp-models-'));
    const calls = join(dir, 'calls'), response = join(dir, 'response');
    writeFileSync(response, JSON.stringify({ models: [{ id: 'chosen', provider: 'provider', name: 'Chosen model' }] }));
    writeFileSync(join(dir, 'omp'), `#!/bin/sh\nprintf '%s\\n' "$*" >> '${calls}'\ncat '${response}'\n`, { mode: 0o755 });
    writeFileSync(join(dir, 'claude'), `#!/bin/sh\necho claude >> '${calls}'\nexit 1\n`, { mode: 0o755 });
    const host = { sshAuth: () => ({}) as never, sshControlDir: dir, userEnv: { PATH: `${dir}:/usr/bin:/bin` }, client: () => undefined };
    const machine = { id: 'here' } as MachineSnapshot;
    expect(plugin.harness?.harness).toBe('omp');
    const offer = await askModels(host, machine, 'omp', AbortSignal.timeout(20_000));
    expect(offer).toEqual({ models: [{ id: 'provider/chosen', name: 'Chosen model' }] });
    const chosen = chosenModel({ 'claude-code': { default: 'claude-only' }, omp: { default: 'provider/chosen' } }, 'omp', undefined, undefined)!;
    expect(launchModelOf(chosen, 'omp', machine.id, offer)).toEqual({ model: 'provider/chosen' });
    writeFileSync(response, '{"models":[]}');
    const fresh = await askModels(host, machine, 'omp', AbortSignal.timeout(20_000));
    expect(fresh).toEqual({ models: [] });
    expect(launchModelOf(chosen, 'omp', machine.id, fresh)).toEqual({ error: expect.stringContaining('offers no model') });
    expect(readFileSync(calls, 'utf8').trim().split('\n')).toEqual(['models ls --json', 'models ls --json']);
  }, 30_000);
});
