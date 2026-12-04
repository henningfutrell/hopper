// Issue #3231 part 2: the monitor role on the one plugin model. None by default; an instance added through the plugins edit
// runs at once, with no restart; one that cannot run is shown with its reason and the others run on; a read that refuses its
// target, throws or hangs is an error the wait check reports, never a crash of the host.
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { Monitor } from '../../src/domain/plugin-monitors.ts';
import { BUILTIN_PLUGINS } from '../../src/plugins/builtin.ts';
import { createPluginHost, type PluginHost } from '../../src/plugins/index.ts';
import { watchThrough } from '../../src/plugins/monitor-slot.ts';
import { PLUGINS } from '../../src/plugins/plugins-config.ts';
import type { PluginDefinition } from '../../src/plugins/sdk.ts';
import type { Built } from '../../src/plugins/source-slots.ts';
import { useTempConfig } from '../support/config.ts';
import { fakeKit, fixedClock, useTempDirs } from './support.ts';

const temp = useTempDirs();
const records = useTempConfig();
let host: PluginHost | undefined;
afterEach(() => { host?.stop(); host = undefined; });

/** A monitor that answers its `state` option for any target but `bad`. */
const statusMonitor: PluginDefinition<'monitor'> = {
  id: 'status-monitor', role: 'monitor', describe: 'answers its state option',
  options: (z) => z.object({ state: z.string().default('up') }),
  async detect() { return { status: 'available' }; },
  create(_ctx, o: { state: string }) {
    return {
      name: 'status-monitor',
      check: (target: string) => (target === 'bad' ? 'not a service' : undefined),
      async watch(target: string) { return { fields: { state: o.state, target } }; },
    };
  },
};
const brokenMonitor: PluginDefinition<'monitor'> = { ...statusMonitor, id: 'broken-monitor', options: undefined, create() { throw new Error('cannot start'); } };

function start(file?: object) {
  const dir = temp();
  const config = records();
  if (file !== undefined) config.set(PLUGINS, file);
  host = createPluginHost({
    pluginDir: join(dir, 'plugins'), config, dataDir: dir, clock: fixedClock, logger: { info() {}, warn() {} }, kit: fakeKit(),
    builtins: [...BUILTIN_PLUGINS, statusMonitor, brokenMonitor], defaultExecutors: [{ name: 'test', plugin: 'test' }], intervalMs: 30,
  });
  return host;
}

describe('the monitor role (issue #3231 part 2)', () => {
  it('is a role, has none by default, and lists its plugins in the catalogue', async () => {
    const h = start();
    await h.start();
    const r = h.report();
    expect(r.roles).toContain('monitor');
    expect(r.monitors).toEqual({ instances: [] });
    expect(r.plugins.find((p) => p.id === 'status-monitor')).toMatchObject({ role: 'monitor', builtin: true, detection: { status: 'available' } });
    expect(await h.watchMonitor('uptime', 'payments')).toBeUndefined();
  });

  it('an instance added through the plugins edit reads at once; one that cannot run shows why and the other runs on', async () => {
    const h = start({ version: 1, monitors: [{ name: 'broken', plugin: 'broken-monitor' }] });
    await h.start();
    const added = await h.edit({ action: 'add', role: 'monitor', plugin: 'status-monitor', name: 'uptime', options: { state: 'down' }, version: h.report().config.version });
    expect(added.ok).toBe(true);
    expect(h.report().monitors.instances).toEqual([
      expect.objectContaining({ instance: { name: 'broken', plugin: 'broken-monitor', options: {} }, active: null, reason: expect.stringContaining('cannot start') }),
      expect.objectContaining({ instance: { name: 'uptime', plugin: 'status-monitor', options: { state: 'down' } }, active: 'status-monitor' }),
    ]);
    expect(h.report().instances).toContainEqual({ role: 'monitor', instance: { name: 'uptime', plugin: 'status-monitor', options: { state: 'down' } } });
    expect(await h.watchMonitor('uptime', 'payments')).toEqual({ fields: { state: 'down', target: 'payments' } });
    await expect(h.watchMonitor('broken', 'payments')).rejects.toThrow(/^monitor broken cannot run: .*cannot start/);
    await expect(h.watchMonitor('uptime', 'bad')).rejects.toThrow('monitor uptime reads no such target: not a service');

    const removed = await h.edit({ action: 'remove', role: 'monitor', name: 'uptime', version: h.report().config.version });
    expect(removed.ok).toBe(true);
    expect(await h.watchMonitor('uptime', 'payments')).toBeUndefined();
  });
});

describe('a read through a monitor', () => {
  const built = (watch: Monitor['watch']): Built<Monitor>[] => [{ spec: { name: 'm', plugin: 'p' }, detection: { status: 'available' }, plugin: 'p', instance: { name: 'm', watch } }];

  it('that hangs ends at its timeout', async () => {
    await expect(watchThrough(built(() => new Promise(() => {})), 'm', 't', 20)).rejects.toThrow('monitor m did not answer in 0 s');
  });

  it('that throws throws; a target too long is refused before the plugin reads it', async () => {
    await expect(watchThrough(built(async () => { throw new Error('503'); }), 'm', 't')).rejects.toThrow('503');
    let reads = 0;
    await expect(watchThrough(built(async () => { reads++; return { fields: {} }; }), 'm', 'x'.repeat(501))).rejects.toThrow('a target is at most 500 characters');
    expect(reads).toBe(0);
  });
});
