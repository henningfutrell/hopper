// Issue #3232 part 7: the built-in playwright browser driver. It connects to a Playwright browser server (here one this test
// starts on loopback, as a browser box's would be) and answers UI observations of a target app: its controls, the status of
// its document, console errors and failed requests, and the result of each action. A dialog never holds it.
// The browser test needs a Chromium for Playwright (`npx playwright install chromium-headless-shell`, or the one
// HOPPER_TEST_CHROMIUM names); without one it is skipped, and says why. The rest needs no browser.
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { chromium, type BrowserServer } from 'playwright-core';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { BrowserDriverPlugin } from '../../src/domain/plugin-browser-drivers.ts';
import type { BrowserDriver } from '../../src/domain/ui-audit-graph.ts';
import { PLAYWRIGHT_VERSION, playwrightPlugin, wsEndpointOf } from '../../src/plugins/browser-driver/playwright/index.ts';
import { BUILTIN_PLUGINS } from '../../src/plugins/builtin.ts';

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

const PAGES: Record<string, string> = {
  '/': `<html lang="en"><head><title>Home</title></head><body>
    <a href="/jobs">Jobs</a><a href="/missing">Old page</a>
    <button id="more" onclick="document.getElementById('extra').hidden = false">Show more</button>
    <button id="ask" onclick="if (confirm('Sure?')) location.href = '/jobs'">Ask</button>
    <div id="extra" hidden><a href="/extra">Extra</a></div>
    <label for="q">Filter</label><input id="q" type="search">
    <form id="f" method="get" action="/jobs"><input name="q" aria-label="Query"></form>
    <script>console.error('boom'); fetch('/api/broken');</script>
  </body></html>`,
  '/jobs': '<html lang="en"><head><title>Jobs</title></head><body><a href="/">Home</a></body></html>',
};

let app: Server | undefined;
let server: BrowserServer | undefined;
let base = '';
let browserTmp: string | undefined;
let skip: string | undefined;

beforeAll(async () => {
  app = createServer((req, res) => {
    const path = (req.url ?? '/').split('?')[0]!;
    if (path === '/api/broken') { res.writeHead(500).end(); return; }
    const body = PAGES[path];
    res.writeHead(body ? 200 : 404, { 'content-type': 'text/html' }).end(body ?? '<html><title>Not found</title></html>');
  });
  await new Promise<void>((r) => app!.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${(app.address() as AddressInfo).port}`;
  // Chromium's own temp dir one level above the run's: its socket paths must stay short (#506).
  browserTmp = mkdtempSync(join(dirname(tmpdir()), 'pw-'));
  try {
    server = await chromium.launchServer({
      host: '127.0.0.1', ...(process.env.HOPPER_TEST_CHROMIUM ? { executablePath: process.env.HOPPER_TEST_CHROMIUM } : {}),
      env: { ...process.env, TMPDIR: browserTmp },
    });
  } catch (e) {
    skip = `no Chromium for Playwright (npx playwright install chromium-headless-shell, or HOPPER_TEST_CHROMIUM): ${(e as Error).message.split('\n')[0]}`;
    console.warn(`playwright-driver: browser test skipped, ${skip}`);
  }
}, 60_000);

afterAll(async () => {
  await server?.close();
  await new Promise<void>((r) => (app ? app.close(() => r()) : r()));
  if (browserTmp) rmSync(browserTmp, { recursive: true, force: true });
});

const driverOf = (): BrowserDriverPlugin =>
  playwrightPlugin.create({ instanceName: 'playwright' } as never, { engine: 'chromium', width: 1280, height: 800 }) as BrowserDriverPlugin;

describe('a playwright session on a browser server', () => {
  const session = async (): Promise<BrowserDriver> => driverOf().connect(server!.wsEndpoint());

  it('answers what the page shows, its errors and its failed requests', async (ctx) => {
    if (skip) return ctx.skip();
    const d = await session();
    try {
      const o = await d.open(`${base}/`);
      expect(o).toMatchObject({ url: `${base}/`, status: 200, title: 'Home', overflowX: false });
      expect(o.elements.map((e) => e.name)).toEqual(expect.arrayContaining(['Jobs', 'Old page', 'Show more', 'Ask', 'Filter']));
      expect(o.elements.find((e) => e.name === 'Extra')).toBeUndefined();
      expect(o.consoleErrors).toContain('boom');
      expect(o.failedRequests).toContainEqual({ url: `${base}/api/broken`, status: 500 });
      const missing = await d.open(`${base}/missing`);
      expect(missing.status).toBe(404);
      expect(missing.consoleErrors.filter((e) => e === 'boom')).toEqual([]);
    } finally {
      await d.close();
    }
  }, 60_000);

  it('takes each action and answers the page after it; a dialog is dismissed', async (ctx) => {
    if (skip) return ctx.skip();
    const d = await session();
    try {
      await d.open(`${base}/`);
      const more = await d.act({ verb: 'click', selector: '#more' });
      expect(more.elements.map((e) => e.name)).toContain('Extra');
      const asked = await d.act({ verb: 'click', selector: '#ask' });
      expect(asked.url).toBe(`${base}/`);
      await d.act({ verb: 'fill', selector: '#q' });
      const followed = await d.act({ verb: 'follow', selector: more.elements.find((e) => e.name === 'Jobs')!.selector });
      expect(followed).toMatchObject({ url: `${base}/jobs`, status: 200, title: 'Jobs' });
      await d.open(`${base}/`);
      const sent = await d.act({ verb: 'submit', selector: '#f' });
      expect(sent.url).toMatch(new RegExp(`^${base}/jobs\\?q=`));
    } finally {
      await d.close();
    }
  }, 60_000);

  it('answers a page that does not load as status 0, not a failure', async (ctx) => {
    if (skip) return ctx.skip();
    const d = await session();
    try {
      const o = await d.open('http://127.0.0.1:1/');
      expect(o).toMatchObject({ url: 'http://127.0.0.1:1/', status: 0 });
      expect(o.consoleErrors.some((e) => e.startsWith('navigation failed'))).toBe(true);
    } finally {
      await d.close();
    }
  }, 60_000);
});
