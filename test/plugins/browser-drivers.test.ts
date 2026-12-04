// Issue #3231 part 3: the browser-driver role on the one plugin model. None by default; an instance added through the plugins
// edit runs at once, with no restart; one that cannot run is shown with its reason and the others run on. The host hands the
// UI audit loop's runner a driver session that checks every answer and ends a call that hangs; it never starts a browser.
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { BrowserDriverPlugin } from '../../src/domain/plugin-browser-drivers.ts';
import type { BrowserDriver, UiObservation } from '../../src/domain/ui-audit-graph.ts';
import { connectThrough } from '../../src/plugins/browser-driver-slot.ts';
import { BUILTIN_PLUGINS } from '../../src/plugins/builtin.ts';
import { createPluginHost, type PluginHost } from '../../src/plugins/index.ts';
import { PLUGINS } from '../../src/plugins/plugins-config.ts';
import type { PluginDefinition } from '../../src/plugins/sdk.ts';
import type { Built } from '../../src/plugins/source-slots.ts';
import { useTempConfig } from '../support/config.ts';
import { fakeKit, fixedClock, useTempDirs } from './support.ts';

const temp = useTempDirs();
const records = useTempConfig();
let host: PluginHost | undefined;
afterEach(() => { host?.stop(); host = undefined; });

const page = (url: string): UiObservation => ({ url, status: 200, title: 'Page', loadMs: 5, elements: [], consoleErrors: [], failedRequests: [], overflowX: false, a11y: [] });

/** A driver that answers a page at each URL it opens, and records the endpoint it connected to. */
const connected: string[] = [];
const fakeDriver: PluginDefinition<'browser-driver'> = {
  id: 'fake-playwright', role: 'browser-driver', describe: 'answers a page at each URL',
  options: (z) => z.object({ browser: z.enum(['playwright', 'puppeteer', 'selenium']).default('playwright') }),
  async detect() { return { status: 'available' }; },
  create(_ctx, o: { browser: 'playwright' | 'puppeteer' | 'selenium' }) {
    return {
      name: 'fake', browser: o.browser,
      async connect(endpoint: string): Promise<BrowserDriver> {
        connected.push(endpoint);
        return { open: async (url) => page(url), act: async () => page('https://app.example.com/next'), close: async () => {} };
      },
    };
  },
};
const brokenDriver: PluginDefinition<'browser-driver'> = { ...fakeDriver, id: 'broken-driver', options: undefined, create() { throw new Error('cannot start'); } };

function start(file?: object) {
  const dir = temp();
  const config = records();
  if (file !== undefined) config.set(PLUGINS, file);
  host = createPluginHost({
    pluginDir: join(dir, 'plugins'), config, dataDir: dir, clock: fixedClock, logger: { info() {}, warn() {} }, kit: fakeKit(),
    builtins: [...BUILTIN_PLUGINS, fakeDriver, brokenDriver], defaultExecutors: [{ name: 'test', plugin: 'test' }], intervalMs: 30,
  });
  return host;
}

describe('the browser-driver role (issue #3231 part 3)', () => {
  it('is a role, has none by default, and lists its plugins in the catalogue', async () => {
    const h = start();
    await h.start();
    const r = h.report();
    expect(r.roles).toContain('browser-driver');
    expect(r.browserDrivers).toEqual({ instances: [] });
    expect(r.plugins.find((p) => p.id === 'fake-playwright')).toMatchObject({ role: 'browser-driver', builtin: true, detection: { status: 'available' } });
    expect(await h.browserDriver('playwright', 'ws://box-1:3000/playwright')).toBeUndefined();
  });

  it('an instance added through the plugins edit connects at once; one that cannot run shows why and the other runs on', async () => {
    const h = start({ version: 1, browserDrivers: [{ name: 'broken', plugin: 'broken-driver' }] });
    await h.start();
    const added = await h.edit({ action: 'add', role: 'browser-driver', plugin: 'fake-playwright', name: 'pw', version: h.report().config.version });
    expect(added.ok).toBe(true);
    expect(h.report().browserDrivers.instances).toEqual([
      expect.objectContaining({ instance: { name: 'broken', plugin: 'broken-driver', options: {} }, active: null, reason: expect.stringContaining('cannot start') }),
      expect.objectContaining({ instance: { name: 'pw', plugin: 'fake-playwright', options: {} }, active: 'fake-playwright' }),
    ]);
    const driver = await h.browserDriver('playwright', 'ws://box-1:3000/playwright');
    expect(connected).toContain('ws://box-1:3000/playwright');
    expect(await driver!.open('https://app.example.com/')).toEqual(page('https://app.example.com/'));
    await driver!.close();
    await expect(driver!.open('https://app.example.com/')).rejects.toThrow('the browser driver session is closed');
    // An instance that cannot run may be of any browser: a lookup that finds no running one says why, never undefined.
    await expect(h.browserDriver('selenium', 'http://selenium:4444/wd/hub')).rejects.toThrow(/^no selenium browser driver can run: broken: .*cannot start/);
    await expect(h.browserDriver('playwright', 'file:///home/me')).rejects.toThrow(/ws, wss, http or https/);

    const removed = await h.edit({ action: 'remove', role: 'browser-driver', name: 'pw', version: h.report().config.version });
    expect(removed.ok).toBe(true);
    await expect(h.browserDriver('playwright', 'ws://box-1:3000/playwright')).rejects.toThrow(/^no playwright browser driver can run: broken/);
    expect((await h.edit({ action: 'remove', role: 'browser-driver', name: 'broken', version: h.report().config.version })).ok).toBe(true);
    expect(await h.browserDriver('playwright', 'ws://box-1:3000/playwright')).toBeUndefined();
  });
});

describe('a session through a browser driver', () => {
  const built = (driver: Partial<BrowserDriver>, browser: BrowserDriverPlugin['browser'] = 'playwright'): Built<BrowserDriverPlugin>[] => [{
    spec: { name: 'd', plugin: 'p' }, detection: { status: 'available' }, plugin: 'p',
    instance: { name: 'd', browser, connect: async () => ({ open: async (u) => page(u), act: async () => page('https://a.example/'), close: async () => {}, ...driver }) },
  }];

  it('refuses an answer that is no UI observation', async () => {
    const d = await connectThrough(built({ open: async () => ({ url: 'x' }) as unknown as UiObservation }), 'playwright', 'ws://box:1');
    await expect(d!.open('https://a.example/')).rejects.toThrow(/browser driver d answered no UI observation/);
  });

  it('ends a call that hangs at its timeout, and a connect that hangs too', async () => {
    const d = await connectThrough(built({ act: () => new Promise(() => {}) }), 'playwright', 'ws://box:1', 20);
    await expect(d!.act({ verb: 'click', selector: '#more' })).rejects.toThrow('browser driver d did not answer in 0 s');
    const slow: Built<BrowserDriverPlugin>[] = [{ spec: { name: 'd', plugin: 'p' }, detection: { status: 'available' }, plugin: 'p', instance: { name: 'd', browser: 'playwright', connect: () => new Promise(() => {}) } }];
    await expect(connectThrough(slow, 'playwright', 'ws://box:1', 20)).rejects.toThrow('browser driver d did not answer in 0 s');
  });

  it('only instances that cannot run: says why', async () => {
    const down: Built<BrowserDriverPlugin>[] = [{ spec: { name: 'd', plugin: 'p' }, detection: { status: 'unavailable', reason: 'x' }, plugin: null, reason: 'no endpoint' }];
    await expect(connectThrough(down, 'playwright', 'ws://box:1')).rejects.toThrow('no playwright browser driver can run: d: no endpoint');
  });
});
