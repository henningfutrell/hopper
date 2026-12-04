// Issue #3232 part 5, through the real daemon and its HTTP server: a UI audit target's deploy fingerprint, read through a
// monitor plugin (the http-status example, on a loopback page), marks the UI graph changed when the target deploys.
//
// Feature: a deploy puts the whole UI graph back on the frontier
//   Scenario: the first report takes the deploy mark; a report after a deploy marks every state changed until it is visited
//   Scenario: a deploy the monitor cannot read changes nothing, and the report is still kept
import { cpSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { UiCoverage } from '../../src/domain/ui-audit-coverage.ts';
import { ADMIN_ID } from '../../src/domain/types.ts';
import { startTestApp, tempDbPath, writePlugins, type TestApp } from '../support/app.ts';

const EXAMPLES = join(import.meta.dirname, '..', '..', 'examples', 'plugins');
const apps: TestApp[] = [];
const cleanups: (() => void)[] = [];
let server: Server | undefined;

afterEach(async () => {
  for (const a of apps.splice(0)) await a.stop();
  for (const c of cleanups.splice(0)) c();
  await new Promise<void>((r) => (server ? server.close(() => r()) : r()));
  server = undefined;
});

/** A loopback page that answers the app's version; `version.v` changes it. */
async function versionPage(): Promise<{ url: string; version: { v: string } }> {
  const version = { v: '1.0.0' };
  server = createServer((req, res) => {
    if (req.url === '/version.json') { res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify({ version: version.v })); return; }
    res.writeHead(500); res.end();
  });
  await new Promise<void>((r) => server!.listen(0, '127.0.0.1', () => r()));
  return { url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, version };
}

async function boot(monitorBase: string): Promise<TestApp> {
  const db = tempDbPath();
  cleanups.push(db.cleanup);
  cpSync(join(EXAMPLES, 'monitor', 'http-status'), join(db.dbPath, '..', 'plugins', 'http-status'), { recursive: true });
  writePlugins(db.dbPath, { version: 1, executors: [{ name: 'test', plugin: 'test' }], jobSources: [], monitors: [{ name: 'deploys', plugin: 'http-status', options: { baseUrl: monitorBase } }] });
  const a = await startTestApp({ dbPath: db.dbPath });
  apps.push(a);
  return a;
}

const BASE = 'https://shop.example.test';
const page = (path: string) => ({
  url: `${BASE}${path}`, status: 200, title: 'Shop', loadMs: 120, consoleErrors: [], failedRequests: [], overflowX: false, a11y: [],
  elements: [{ selector: 'a#cart', kind: 'link', name: 'Cart', href: `${BASE}/cart`, enabled: true }],
});
const FIRST = { target: 'shop', visits: [{ observation: page('/'), allowedActions: 1 }, { observation: page('/cart'), allowedActions: 1, from: '/', action: { verb: 'follow', selector: 'a#cart' } }] };
const ROOT = { target: 'shop', visits: [{ observation: page('/'), allowedActions: 1 }] };

async function withTarget(a: TestApp, deployTarget: string): Promise<string> {
  const token = await a.login();
  const set = await a.ui('/ui/api/ui-audit', { targets: [{ name: 'shop', baseUrl: BASE, deploy: { monitor: 'deploys', target: deployTarget } }] }, { token });
  expect(set.status).toBe(200);
  return token;
}

const changed = async (a: TestApp): Promise<string[]> =>
  (await a.api<{ coverage: UiCoverage[] }>('GET', '/api/ui-audit')).body.coverage[0]!.routes.filter((r) => r.changed).map((r) => r.route);

describe('a UI audit target\'s deploy fingerprint (issue #3232 part 5)', () => {
  it('takes the mark at the first report, and marks every state changed after a deploy until it is visited', async () => {
    const v = await versionPage();
    const a = await boot(v.url);
    const token = await withTarget(a, '/version.json');

    expect((await a.ui('/ui/api/ui-audit/slices', FIRST, { token })).body).toMatchObject({ visited: 2, deploy: 'first' });
    expect(a.user(ADMIN_ID).store.uiGraph.deploy('shop')).toEqual({ fingerprint: expect.any(String), seenAt: expect.any(String) });
    expect((await a.ui('/ui/api/ui-audit/slices', ROOT, { token })).body).toMatchObject({ deploy: 'same' });
    expect(await changed(a)).toEqual([]);

    v.version.v = '1.0.1';
    expect((await a.ui('/ui/api/ui-audit/slices', ROOT, { token })).body).toMatchObject({ deploy: 'changed' });
    // The root was visited in that slice; the cart waits on the frontier as changed.
    expect(await changed(a)).toEqual(['/cart']);
    const view = (await a.api<{ coverage: UiCoverage[] }>('GET', '/api/ui-audit')).body.coverage[0]!;
    expect(view.frontier[0]).toBe('/cart');
    const events = await a.events('types=ui_audit.slice_recorded');
    expect(events.map((e) => e.data.deploy)).toEqual(['first', 'same', 'changed']);
  });

  it('changes nothing when the monitor cannot read the deploy, and keeps the report', async () => {
    const v = await versionPage();
    const a = await boot(v.url);
    const token = await withTarget(a, 'no-slash');
    const r = await a.ui('/ui/api/ui-audit/slices', FIRST, { token });
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ visited: 2, deploy: 'unread' });
    expect(a.user(ADMIN_ID).store.uiGraph.deploy('shop')).toBeUndefined();
    expect(a.user(ADMIN_ID).store.uiGraph.states('shop')).toHaveLength(2);
  });
});
