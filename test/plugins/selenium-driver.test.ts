// Issue #3232 part 8: the built-in selenium browser driver. It connects, through Selenium's own client, to a WebDriver
// server (a Selenium hub or node; here a ChromeDriver this test starts on loopback) and answers the same UI observations as
// every browser driver (`browser-driver-cases.ts`). It is off until an admin turns the selenium driver on.
// The browser test needs a ChromeDriver and a Chrome it finds (HOPPER_TEST_CHROMEDRIVER, or chromedriver on PATH); without
// them it is skipped, and says why.
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import type { BrowserDriverPlugin } from '../../src/domain/plugin-browser-drivers.ts';
import { parseUiAuditSettings } from '../../src/domain/ui-audit-settings.ts';
import { BUILTIN_PLUGINS } from '../../src/plugins/builtin.ts';
import { SELENIUM_VERSION, consoleTextOf, seleniumPlugin, serverUrlOf } from '../../src/plugins/browser-driver/selenium/index.ts';
import { startWebDriver, type LocalServer } from '../support/local-browser.ts';
import { browserDriverCases } from './browser-driver-cases.ts';

const OPTIONS = { browserName: 'chrome', width: 1280, height: 800, headless: true } as const;
const driverOf = (): BrowserDriverPlugin => seleniumPlugin.create({ instanceName: 'grid' } as never, OPTIONS) as BrowserDriverPlugin;

describe('the selenium plugin', () => {
  it('is a built-in browser driver for selenium targets', () => {
    expect(BUILTIN_PLUGINS).toContain(seleniumPlugin);
    expect(seleniumPlugin.role).toBe('browser-driver');
    expect(driverOf()).toMatchObject({ name: 'grid', browser: 'selenium' });
  });

  it('pins its client', () => {
    const pkg = JSON.parse(readFileSync(new URL('../../package.json', import.meta.url), 'utf8')) as { dependencies: Record<string, string> };
    expect(pkg.dependencies['selenium-webdriver']).toBe(SELENIUM_VERSION);
  });

  it('reaches a WebDriver server over http only', () => {
    expect(serverUrlOf('http://127.0.0.1:4444')).toBe('http://127.0.0.1:4444');
    expect(serverUrlOf('https://grid.example/wd/hub')).toBe('https://grid.example/wd/hub');
    expect(() => serverUrlOf('ws://127.0.0.1:4444')).toThrow(/a WebDriver server is reached over http or https/);
  });

  it('reads the text of a console message from the browser log', () => {
    expect(consoleTextOf('http://127.0.0.1:8080/ 7:30 "boom"')).toBe('boom');
    expect(consoleTextOf('http://127.0.0.1:8080/ 7:30 "a" 2')).toBe('"a" 2');
    expect(consoleTextOf('http://127.0.0.1:8080/app.js 1:5 Uncaught Error: no')).toBe('Uncaught Error: no');
    expect(consoleTextOf('http://127.0.0.1:8080/api/broken - Failed to load resource: 500')).toBe('Failed to load resource: 500');
  });

  it('is a target\'s driver only while an admin turned it on', () => {
    const target = { name: 'app', baseUrl: 'http://127.0.0.1:8080', driver: 'selenium' };
    expect(parseUiAuditSettings({ targets: [target] })).toEqual({ error: expect.stringMatching(/the driver selenium is off/) });
    const on = parseUiAuditSettings({ drivers: { selenium: true }, targets: [target] });
    expect('settings' in on && on.settings.targets[0]?.driver).toBe('selenium');
  });
});

let server: LocalServer | undefined;

browserDriverCases({
  name: 'selenium',
  async start() {
    const s = await startWebDriver();
    if (typeof s === 'string') return s;
    server = s;
    try {
      await (await driverOf().connect(s.endpoint)).close();
      return undefined;
    } catch (e) {
      return `ChromeDriver started no Chrome: ${(e as Error).message.split('\n')[0]}`;
    }
  },
  stop: async () => { await server?.stop(); },
  session: () => driverOf().connect(server!.endpoint),
});
