// Issue #3477: an edit that would let omp run on a machine without herdr is refused before anything is written, with the
// code `herdr-required`. Only a machine that newly gets omp is asked: an edit of its lanes is not.
import { describe, expect, it } from 'vitest';
import type { ConfiguredInstance, PluginsEdit } from '../../src/domain/types.ts';
import { herdrInstallAt, herdrInstallIn } from '../../src/domain/herdr-install.ts';
import { herdrInstallFor } from '../../src/users/herdr-install.ts';
import { applyMachineEdit, type MachineEditContext } from '../../src/plugins/attached-edit.ts';
import { herdrRefusal, newHerdrNeeds } from '../../src/plugins/herdr-guard.ts';
import { TEST_HOST_KEY } from '../support/ssh.ts';

const exec = (name: string, plugin = name): ConfiguredInstance => ({ role: 'executor', instance: { name, plugin } });
const machine = (name: string, plugin: string, executors?: string[]): ConfiguredInstance => ({ role: 'machine-source', instance: { name, plugin, options: executors ? { executors } : {} } });
const CONFIGURED = [exec('claude'), exec('pi', 'omp'), machine('studio', 'client', ['claude']), machine('old', 'client', ['pi']), machine('here', 'local')];
const options = (name: string, o: Record<string, unknown>): PluginsEdit => ({ action: 'options', role: 'machine-source', name, options: o, version: 'v1' });

describe('which machines newly get omp', () => {
  it('a machine whose executors now name an omp instance', () => {
    expect(newHerdrNeeds(options('studio', { executors: ['claude', 'pi'] }), CONFIGURED)).toEqual([{ executor: 'pi', machine: 'studio' }]);
  });

  it('not one that had it, that loses it, or that gets another executor', () => {
    expect(newHerdrNeeds(options('old', { executors: ['pi'], lanes: 3 }), CONFIGURED)).toEqual([]);
    expect(newHerdrNeeds(options('old', { executors: ['claude'] }), CONFIGURED)).toEqual([]);
    expect(newHerdrNeeds(options('studio', { executors: ['claude'] }), CONFIGURED)).toEqual([]);
  });

  it('a new omp executor: this machine, when it names no executors and so runs every one', () => {
    expect(newHerdrNeeds({ action: 'add', role: 'executor', plugin: 'omp', name: 'omp', version: 'v1' }, CONFIGURED)).toEqual([{ executor: 'omp', machine: 'here' }]);
    expect(newHerdrNeeds({ action: 'add', role: 'executor', plugin: 'codex', name: 'codex', version: 'v1' }, CONFIGURED)).toEqual([]);
  });
});

describe('the refusal', () => {
  const edit = options('studio', { executors: ['pi'] });
  it('names the machine and what to install, with its own code', async () => {
    expect(await herdrRefusal(edit, CONFIGURED, async () => true)).toEqual({
      ok: false, code: 'herdr-required',
      error: 'herdr is required: pi does not run on studio, because herdr is not installed there. Install herdr on that machine (https://herdr.dev), or ask its user to install it, then save again.',
    });
  });

  it('none when herdr is there; a machine that cannot be asked is a conflict', async () => {
    expect(await herdrRefusal(edit, CONFIGURED, async () => false)).toBeUndefined();
    expect(await herdrRefusal(edit, CONFIGURED, async () => { throw new Error('client studio is not dialled in'); }))
      .toEqual({ ok: false, code: 'conflict', error: 'could not check that herdr is installed on studio, which pi needs: client studio is not dialled in' });
  });
});

describe('the herdr install pack in a refusal (issue #3483)', () => {
  it('names the line that installs herdr there, at the URL that machine reaches', async () => {
    const r = await herdrRefusal(options('studio', { executors: ['pi'] }), CONFIGURED, async () => true, async (m) => herdrInstallAt(`http://${m}.test/`));
    expect(r).toMatchObject({ code: 'herdr-required', error: expect.stringContaining("run it: curl -fsSL 'http://studio.test/client/herdr' | sh — then save again.") });
    expect(herdrInstallIn(r!.error)).toEqual({ url: 'http://studio.test/client/herdr', command: "curl -fsSL 'http://studio.test/client/herdr' | sh" });
    expect(herdrInstallIn('herdr is required: install it')).toBeUndefined();
  });

  it('a client target: the URL it dialled in at, never its door; one not known: the hopper\'s own address', async () => {
    const studio = { id: 'studio', label: '', maxLanes: 1, online: true, executors: [], client: { door: 'http://127.0.0.1:9' } };
    const pack = herdrInstallFor({ machines: async () => [studio], url: (m) => (m.client ? m.client.door ?? 'http://dialled.test' : 'http://127.0.0.1:1'), otherwise: () => 'http://lan.test:1' });
    expect((await pack('studio')).url).toBe('http://dialled.test/client/herdr');
    expect((await pack('box')).url).toBe('http://lan.test:1/client/herdr');
    expect((await pack()).url).toBe('http://127.0.0.1:1/client/herdr');
  });
});

describe('adding a machine with omp', () => {
  let written: unknown;
  const ctx = (o: Partial<MachineEditContext>): MachineEditContext => ({
    config: { read: () => ({ version: 1 }), version: () => 'v1', write: (_n, next) => { written = next; return true; } },
    configured: [], executors: [{ name: 'claude', plugin: 'claude' }, { name: 'pi', plugin: 'omp' }], defaults: { lanes: 1, executors: ['claude'] },
    sshTargets: () => ({ targets: ['box'] }), resolveTarget: async () => ({ hostKey: TEST_HOST_KEY }), startSession: async () => undefined, machineOptionsOf: () => [],
    localMachine: true, isThisMachine: async () => false, herdrMissingHere: async () => false, herdrInstall: async (m = 'here') => herdrInstallAt(`http://${m}.test`), ...o,
  });

  it('an ssh target: herdr is looked for there, and none refuses the add', async () => {
    const asked: boolean[] = [];
    const r = await applyMachineEdit({ action: 'add', name: 'box', ssh: 'box', executors: ['pi'], version: 'v1' } as never, ctx({
      resolveTarget: async (_s, q) => { asked.push(q.herdr); throw new Error('box: herdr not found: not on its PATH, not in ~/.local/bin'); },
    }));
    expect(asked).toEqual([true]);
    expect(r).toMatchObject({ ok: false, code: 'herdr-required', error: expect.stringMatching(/^herdr is required: pi does not run on box.*'http:\/\/box\.test\/client\/herdr' \| sh/) });
  });

  it('an ssh target with herdr is added, with no herdr session of its own to keep', async () => {
    expect(await applyMachineEdit({ action: 'add', name: 'box', ssh: 'box', executors: ['pi'], version: 'v1' } as never, ctx({}))).toEqual({ ok: true, changed: true });
    expect(written).toMatchObject({ machines: [{ name: 'box', options: { herdr: false, executors: ['pi'] } }] });
  });

  it('this machine: refused with no herdr here', async () => {
    const r = await applyMachineEdit({ action: 'add', name: 'here', executors: ['pi'], version: 'v1' } as never, ctx({ herdrMissingHere: async () => true }));
    expect(r).toMatchObject({ ok: false, code: 'herdr-required', error: expect.stringContaining('http://here.test/client/herdr') });
  });
});
