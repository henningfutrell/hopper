// Issue #3232 part 3, through the real daemon and its HTTP server: an audit slice's report, sent by its runner, updates the
// UI graph in the database and keeps each UI finding as a pending Signal, once per finding key.
//
// Feature: an audit slice's findings enter Signal intake
//   Scenario: a report folds its visits into the UI graph and keeps each finding as a pending Signal
//   Scenario: the same finding sent again opens no second Signal, and the coverage names it beside its route
//   Scenario: a report for a target the settings do not name, or with a bad body, is refused and changes nothing
import { afterEach, describe, expect, it } from 'vitest';
import type { UiCoverage } from '../../src/domain/ui-audit-coverage.ts';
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

const BASE = 'https://shop.example.test';
const page = (path: string, over: Record<string, unknown> = {}) => ({
  url: `${BASE}${path}`, status: 200, title: 'Shop', loadMs: 120, consoleErrors: [], failedRequests: [], overflowX: false, a11y: [],
  elements: [{ selector: 'a#cart', kind: 'link', name: 'Cart', href: `${BASE}/cart`, enabled: true }], ...over,
});
const REPORT = {
  target: 'shop',
  visits: [
    { observation: page('/'), allowedActions: 1 },
    { observation: page('/cart', { consoleErrors: ['TypeError: total is undefined'] }), allowedActions: 1, from: '/', action: { verb: 'follow', selector: 'a#cart' } },
  ],
};
type Slice = { visited: number; discovered: number; changed: number; skipped: number; findings: number; newFindings: number };

async function withTarget(a: TestApp): Promise<string> {
  const token = await a.login();
  expect((await a.ui('/ui/api/ui-audit', { targets: [{ name: 'shop', baseUrl: BASE }] }, { token })).status).toBe(200);
  return token;
}

describe('an audit slice report (issue #3232 part 3)', () => {
  it('folds its visits into the UI graph and keeps each finding as a pending Signal', async () => {
    const a = await boot();
    const token = await withTarget(a);
    const r = await a.ui<Slice>('/ui/api/ui-audit/slices', REPORT, { token });
    expect(r.status).toBe(200);
    expect(r.body).toEqual({ visited: 2, discovered: 1, changed: 0, skipped: 0, findings: 1, newFindings: 1 });
    const store = a.user(ADMIN_ID).store;
    expect(store.uiGraph.states('shop').map((s) => [s.id, s.visits])).toEqual([['/', 1], ['/cart', 1]]);
    expect(store.uiGraph.transitions('shop')).toEqual([expect.objectContaining({ from: '/', to: '/cart', action: { verb: 'follow', selector: 'a#cart' } })]);
    const signals = store.signals.withPrefix('ui-audit:shop:');
    expect(signals).toEqual([expect.objectContaining({ sourceType: 'ui-audit', source: 'shop', trust: 'pending', url: `${BASE}/cart`, links: [{ kind: 'service', ref: 'ui:shop' }] })]);
    expect(signals[0]!.payload.text).toContain('Found: TypeError: total is undefined');
    const events = await a.events('types=ui_audit.slice_recorded');
    expect(events.map((e) => e.data)).toEqual([expect.objectContaining({ target: 'shop', visited: 2, findings: 1, newFindings: 1 })]);
  });

  it('opens no second Signal for the same finding, and names it beside its route in the coverage', async () => {
    const a = await boot();
    const token = await withTarget(a);
    await a.ui('/ui/api/ui-audit/slices', REPORT, { token });
    const again = await a.ui<Slice>('/ui/api/ui-audit/slices', REPORT, { token });
    expect(again.body).toMatchObject({ findings: 1, newFindings: 0 });
    expect(a.user(ADMIN_ID).store.signals.withPrefix('ui-audit:shop:')).toHaveLength(1);
    const view = (await a.api<{ coverage: UiCoverage[] }>('GET', '/api/ui-audit')).body;
    expect(view.coverage[0]).toMatchObject({ findings: 1, visited: 2 });
    expect(view.coverage[0]!.routes.find((x) => x.route === '/cart')).toMatchObject({ visits: 2, findings: 1 });
  });

  it('refuses a target the settings do not name, and a bad body, and changes nothing', async () => {
    const a = await boot();
    const token = await withTarget(a);
    expect((await a.ui('/ui/api/ui-audit/slices', { ...REPORT, target: 'other' }, { token })).status).toBe(404);
    expect((await a.ui('/ui/api/ui-audit/slices', { target: 'shop', visits: [{ observation: { url: 'x' } }] }, { token })).status).toBe(400);
    expect(a.user(ADMIN_ID).store.uiGraph.states('shop')).toEqual([]);
    expect(a.user(ADMIN_ID).store.signals.withPrefix('ui-audit:')).toEqual([]);
  });
});
