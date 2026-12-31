import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { BUILTIN_PLUGINS } from '../../src/plugins/builtin.ts';
import plugin, { herdrOmpPlugin, ompArgsFor } from '../../src/plugins/executor/herdr-omp/index.ts';
import { createFakeHerdrClient } from '../../src/executors/herdr/index.ts';
import { optionsJsonSchema } from '../../src/plugins/options.ts';
import { needsHerdr } from '../../src/plugins/attached-edit.ts';
import { requiresHerdr } from '../../src/executors/herdr-required.ts';
import { newHerdrNeeds } from '../../src/plugins/herdr-guard.ts';
import { HOPPER_IO_EXECUTORS } from '../../src/domain/hopper-io-state.ts';
import { fakeKit } from './support.ts';

const options = (raw = {}) => plugin.options!(z).parse(raw);

describe('herdr-omp', () => {
  it('is independently selectable with omp model settings and no Claude options', () => {
    expect(BUILTIN_PLUGINS.find((p) => p.id === 'herdr-omp')).toBe(plugin);
    expect(plugin.harness?.harness).toBe('omp');
    expect(options()).toMatchObject({ bin: 'herdr', ompBin: 'omp', session: 'hopper', yolo: true, args: [], unattended: true, jobWorktrees: true, sharedDependencies: true });
    const schema = optionsJsonSchema(plugin) as { properties: Record<string, { commandBearing?: boolean }> };
    expect(schema.properties.claudeBin).toBeUndefined();
    expect(schema.properties.trustWorkdir).toBeUndefined();
    for (const key of ['bin', 'ompBin', 'args', 'yolo']) expect(schema.properties[key]?.commandBearing).toBe(true);
    expect(() => options({ session: 'default' })).toThrow(/default/);
  });

  it('detects herdr and omp without requiring or invoking Claude', async () => {
    const asked: string[] = [];
    const result = await plugin.detect!(fakeKit({ which: async (bin) => { asked.push(bin); return bin === 'claude' ? undefined : `/bin/${bin}`; } }), options());
    expect(result).toEqual({ status: 'available', detail: '/bin/herdr, /bin/omp' });
    expect(asked).toEqual(['herdr', 'omp']);
  });

  it.each(['herdr', 'omp'])('refuses detection when %s is absent', async (missing) => {
    expect(await plugin.detect!(fakeKit({ which: async (bin) => bin === missing ? undefined : `/bin/${bin}` }), options()))
      .toEqual({ status: 'unavailable', reason: `${missing} not found: ${missing}` });
  });

  it('checks an explicitly configured omp binary but does not invent an agent executable flag', async () => {
    const asked: string[] = [];
    await plugin.detect!(fakeKit({ which: async (bin) => { asked.push(bin); return bin; } }), options({ ompBin: '/tools/omp' }));
    expect(asked).toEqual(['herdr', '/tools/omp']);
    expect(ompArgsFor(true, ['--model', 'provider/model'])).toEqual(['--auto-approve', '--model', 'provider/model']);
  });

  it('uses the herdr seam for detection without touching installed CLIs', async () => {
    const seam = herdrOmpPlugin(createFakeHerdrClient());
    expect(await seam.detect!(fakeKit({ which: async () => { throw new Error('must not run'); } }), options())).toMatchObject({ status: 'available' });
  });

  it('makes yolo the sole owner of bypass arguments, without losing ordinary arguments', () => {
    const args = ['--auto-approve', '--auto-approve=false', '--dangerously-skip-permissions', '--allow-dangerously-skip-permissions', '--yolo', '--approval-mode', 'yolo', '--approval-mode=write', '--model', 'provider/model'];
    expect(ompArgsFor(false, args)).toEqual(['--approval-mode', 'always-ask', '--model', 'provider/model']);
    expect(ompArgsFor(true, args)).toEqual(['--auto-approve', '--model', 'provider/model']);
    expect(args[0]).toBe('--auto-approve');
  });

  it('requires herdr for custom-named instances and advertises the public executor kind', () => {
    expect(requiresHerdr('herdr-omp')).toBe(true);
    expect(needsHerdr(['interactive'], [{ name: 'interactive', plugin: 'herdr-omp' }])).toBe(true);
    expect(needsHerdr(['print'], [{ name: 'print', plugin: 'omp' }])).toBe(false);
    expect(newHerdrNeeds({ action: 'add', role: 'executor', plugin: 'herdr-omp', name: 'interactive', version: 'v1' }, [
      { role: 'machine-source', instance: { name: 'here', plugin: 'local' } },
    ])).toEqual([{ executor: 'interactive', machine: 'here' }]);
    expect(HOPPER_IO_EXECUTORS).toContain('herdr-omp');
  });
});
