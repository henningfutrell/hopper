// Issue #3232 part 7: the built-in playwright browser driver. It connects to a Playwright browser server (here one this test
// starts on loopback, as a browser box's would be) and answers UI observations of a target app: its controls, the status of
// its document, console errors and failed requests, and the result of each action. A dialog never holds it.
// The browser test needs a Chromium for Playwright (`npx playwright install chromium-headless-shell`, or the one
// HOPPER_TEST_CHROMIUM names); without one it is skipped, and says why. The rest needs no browser.
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { chromium, type BrowserServer } from 'playwright-core';
import { describe, expect, it } from 'vitest';
import type { BrowserDriverPlugin } from '../../src/domain/plugin-browser-drivers.ts';
import { PLAYWRIGHT_VERSION, playwrightPlugin, wsEndpointOf } from '../../src/plugins/browser-driver/playwright/index.ts';
import { BUILTIN_PLUGINS } from '../../src/plugins/builtin.ts';
import { browserDriverCases } from './browser-driver-cases.ts';

const root = new URL('../../', import.meta.url);

describe('the playwright plugin', () => {
  it('is a built-in browser driver for playwright targets', () => {
    expect(BUILTIN_PLUGINS).toContain(playwrightPlugin);
    expect(playwrightPlugin.role).toBe('browser-driver');
  });

  it('pins the client to the version its browser server image is built with', () => {
    const pkg = JSON.parse(readFileSync(new URL('package.json', root), 'utf8')) as { dependencies: Record<string, string> };
    expect(pkg.dependencies['playwright-core']).toBe(PLAYWRIGHT_VERSION);
    const docker = readFileSync(new URL('scripts/browser-server/Dockerfile', root), 'utf8');
    expect(docker).toContain(`mcr.microsoft.com/playwright:v${PLAYWRIGHT_VERSION}-`);
    expect(docker).toContain(`playwright-core@${PLAYWRIGHT_VERSION}`);
    expect(docker).toMatch(/run-server.*--host", "127\.0\.0\.1"/);
  });

  it('reaches an http endpoint as the same ws server', () => {
    expect(wsEndpointOf('http://127.0.0.1:9323/')).toBe('ws://127.0.0.1:9323/');
    expect(wsEndpointOf('https://browser.example/pw')).toBe('wss://browser.example/pw');
    expect(wsEndpointOf('ws://127.0.0.1:9323/')).toBe('ws://127.0.0.1:9323/');
  });
});

let server: BrowserServer | undefined;
let browserTmp: string | undefined;

const driverOf = (): BrowserDriverPlugin =>
  playwrightPlugin.create({ instanceName: 'playwright' } as never, { engine: 'chromium', width: 1280, height: 800 }) as BrowserDriverPlugin;

browserDriverCases({
  name: 'playwright',
  async start() {
    // Chromium's own temp dir one level above the run's: its socket paths must stay short (#506).
    browserTmp = mkdtempSync(join(dirname(tmpdir()), 'pw-'));
    try {
      server = await chromium.launchServer({
        host: '127.0.0.1', ...(process.env.HOPPER_TEST_CHROMIUM ? { executablePath: process.env.HOPPER_TEST_CHROMIUM } : {}),
        env: { ...process.env, TMPDIR: browserTmp },
      });
      return undefined;
    } catch (e) {
      return `no Chromium for Playwright (npx playwright install chromium-headless-shell, or HOPPER_TEST_CHROMIUM): ${(e as Error).message.split('\n')[0]}`;
    }
  },
  async stop() {
    await server?.close();
    if (browserTmp) rmSync(browserTmp, { recursive: true, force: true });
  },
  session: () => driverOf().connect(server!.wsEndpoint()),
});
