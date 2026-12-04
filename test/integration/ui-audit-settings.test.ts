// Issue #3232 part 2, through the real daemon and its HTTP server: the UI audit loop's settings, kept in the database and
// set through the UI session, and each target's coverage read from the UI graph.
//
// Feature: the UI audit loop is configurable, and its coverage is visible
//   Scenario: a fresh hopper answers the loop on, no target, Playwright only
//   Scenario: an admin sets a target; the next read answers it and its coverage, recorded once, with no restart
//   Scenario: a target with a bad URL, a driver that is off, or a login with more than its vault item is refused
import { afterEach, describe, expect, it } from 'vitest';
import type { UiCoverage } from '../../src/domain/ui-audit-coverage.ts';
import type { UiAuditSettings } from '../../src/domain/ui-audit-settings.ts';
import { rootState } from '../../src/domain/ui-audit-graph.ts';
import { ADMIN_ID } from '../../src/domain/types.ts';
import { startTestApp, tempDbPath, type TestApp } from '../support/app.ts';

const apps: TestApp[] = [];
const cleanups: (() => void)[] = [];

async function boot(): Promise<TestApp> {
  const db = tempDbPath();
  cleanups.push(db.cleanup);
  const a = await startTestApp({ dbPath: db.dbPath });
  apps.push(a);
  return a;
}

afterEach(async () => {
  for (const a of apps.splice(0)) await a.stop();
  for (const c of cleanups.splice(0)) c();
});

type View = { settings: UiAuditSettings; coverage: UiCoverage[] };
const read = async (a: TestApp) => (await a.api<View>('GET', '/api/ui-audit')).body;
const TARGET = { name: 'shop', baseUrl: 'https://shop.example.test/app/', everyMinutes: 30, budget: { steps: 20 }, deny: ['Archive'], login: { vaultItem: 'shop/login' } };

describe('the UI audit settings (issue #3232 part 2)', () => {
  it('are the defaults on a fresh hopper: no target, so nothing runs', async () => {
    const a = await boot();
    expect(await read(a)).toEqual({ settings: { on: true, drivers: { puppeteer: false, selenium: false }, targets: [] }, coverage: [] });
  });

  it('are set by an admin, read back with each target\'s coverage, and recorded once', async () => {
    const a = await boot();
    const token = await a.login();
    const set = await a.ui<View>('/ui/api/ui-audit', { targets: [TARGET] }, { token });
    expect(set.status).toBe(200);
    expect(set.body.settings.targets[0]).toMatchObject({ name: 'shop', baseUrl: 'https://shop.example.test/app', everyMinutes: 30, budget: { seconds: 300, steps: 20, depth: 6 }, driver: 'playwright', deny: ['archive'], login: { vaultItem: 'shop/login' } });
    a.user(ADMIN_ID).store.uiGraph.putStates([{ ...rootState('shop', '2026-12-04T00:00:00.000Z'), visits: 1, lastVisitedAt: '2026-12-04T01:00:00.000Z' }]);
    const v = await read(a);
    expect(v.settings.targets.map((t) => t.name)).toEqual(['shop']);
    expect(v.coverage).toEqual([expect.objectContaining({ target: 'shop', on: true, states: 1, visited: 1, frontier: ['/'] })]);
    const changes = await a.events('types=ui_audit.changed');
    expect(changes.map((e) => e.data)).toEqual([expect.objectContaining({ on: true, targets: ['shop'], off: [], drivers: ['playwright'] })]);
  });

  it('turn a driver on before a target may use it, and the loop off', async () => {
    const a = await boot();
    const token = await a.login();
    const selenium = { ...TARGET, driver: 'selenium' };
    expect((await a.ui('/ui/api/ui-audit', { targets: [selenium] }, { token })).status).toBe(400);
    const set = await a.ui<View>('/ui/api/ui-audit', { on: false, drivers: { selenium: true }, targets: [selenium] }, { token });
    expect(set.status).toBe(200);
    expect((await read(a)).settings).toMatchObject({ on: false, drivers: { puppeteer: false, selenium: true } });
  });

  it('refuse a bad URL, a login with more than its vault item, and a target named twice', async () => {
    const a = await boot();
    const token = await a.login();
    for (const targets of [
      [{ ...TARGET, baseUrl: 'https://user:pw@shop.example.test' }],
      [{ ...TARGET, login: { vaultItem: 'shop/login', password: 'x' } }],
      [TARGET, TARGET],
    ]) {
      const r = await a.ui<{ error: string }>('/ui/api/ui-audit', { targets }, { token });
      expect(r.status).toBe(400);
    }
    expect((await read(a)).settings.targets).toEqual([]);
  });
});
