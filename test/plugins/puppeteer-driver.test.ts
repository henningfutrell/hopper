// Issue #3232 part 8: the built-in puppeteer browser driver. It connects, through Puppeteer's own client, to a Chrome
// DevTools endpoint (here a Chromium this test starts on loopback, as a browser box's would be) and answers the same UI
// observations as every browser driver (`browser-driver-cases.ts`). It is off until an admin turns the puppeteer driver on.
// The browser test needs a Chromium (HOPPER_TEST_CHROMIUM, Playwright's, or one on PATH); without one it is skipped.
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import type { BrowserDriverPlugin } from '../../src/domain/plugin-browser-drivers.ts';
import { parseUiAuditSettings } from '../../src/domain/ui-audit-settings.ts';
import { BUILTIN_PLUGINS } from '../../src/plugins/builtin.ts';
import { PUPPETEER_VERSION, connectOptionsOf, puppeteerPlugin } from '../../src/plugins/browser-driver/puppeteer/index.ts';
import { startDevTools, type LocalServer } from '../support/local-browser.ts';
import { browserDriverCases } from './browser-driver-cases.ts';

describe('the puppeteer plugin', () => {
  it('is a built-in browser driver for puppeteer targets', () => {
    expect(BUILTIN_PLUGINS).toContain(puppeteerPlugin);
    expect(puppeteerPlugin.role).toBe('browser-driver');
    const d = puppeteerPlugin.create({ instanceName: 'cdp' } as never, { width: 1280, height: 800 }) as BrowserDriverPlugin;
    expect(d).toMatchObject({ name: 'cdp', browser: 'puppeteer' });
  });

  it('pins its client', () => {
    const pkg = JSON.parse(readFileSync(new URL('../../package.json', import.meta.url), 'utf8')) as { dependencies: Record<string, string> };
    expect(pkg.dependencies['puppeteer-core']).toBe(PUPPETEER_VERSION);
  });

  it('reaches an http endpoint by its browser URL and a ws endpoint as it is', () => {
    expect(connectOptionsOf('http://127.0.0.1:9222')).toEqual({ browserURL: 'http://127.0.0.1:9222' });
    expect(connectOptionsOf('ws://127.0.0.1:9222/devtools/browser/x')).toEqual({ browserWSEndpoint: 'ws://127.0.0.1:9222/devtools/browser/x' });
  });

  it('is a target\'s driver only while an admin turned it on', () => {
    const target = { name: 'app', baseUrl: 'http://127.0.0.1:8080', driver: 'puppeteer' };
    expect(parseUiAuditSettings({ targets: [target] })).toEqual({ error: expect.stringMatching(/the driver puppeteer is off/) });
    const on = parseUiAuditSettings({ drivers: { puppeteer: true }, targets: [target] });
    expect('settings' in on && on.settings.targets[0]?.driver).toBe('puppeteer');
  });
});

let server: LocalServer | undefined;

browserDriverCases({
  name: 'puppeteer',
  async start() {
    const s = await startDevTools();
    if (typeof s === 'string') return s;
    server = s;
    return undefined;
  },
  stop: async () => { await server?.stop(); },
  session: () => (puppeteerPlugin.create({ instanceName: 'puppeteer' } as never, { width: 1280, height: 800 }) as BrowserDriverPlugin)
    .connect(server!.endpoint),
});
