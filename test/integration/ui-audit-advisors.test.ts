// Issue #3293, through the real daemon and its HTTP server: the UI audit loop asks the advisor plugins about each UI state an
// audit slice visited, and keeps their findings as UI findings of the `advisor` check — pending Signals, once per key, that show
// the problem, explain it, offer an alternative and ask for the design concept before any code.
//
// Feature: advisor plugins review the UI the audit loop walks
//   Scenario: the default designer reports on a busy, yellow page; a calm page gets no advisor finding
//   Scenario: a target that names no advisor gets none; advisors removed from the plugins config give none
import { afterEach, describe, expect, it } from 'vitest';
import { ADMIN_ID } from '../../src/domain/types.ts';
import { startTestApp, tempDbPath, writePlugins, type TestApp } from '../support/app.ts';

const apps: TestApp[] = [];
const cleanups: (() => void)[] = [];

async function boot(plugins?: object): Promise<TestApp> {
  const db = tempDbPath();
  cleanups.push(db.cleanup);
  if (plugins) writePlugins(db.dbPath, plugins);
  const a = await startTestApp({ dbPath: db.dbPath });
  apps.push(a);
  return a;
}

afterEach(async () => {
  for (const a of apps.splice(0)) await a.stop();
  for (const c of cleanups.splice(0)) c();
});

const BASE = 'https://shop.example.test';
const links = (n: number) => Array.from({ length: n }, (_, i) => ({ selector: `a:nth-of-type(${i + 1})`, kind: 'link', name: `Product ${i}`, href: `${BASE}/products/${i}`, enabled: true }));
const page = (path: string, over: Record<string, unknown> = {}) => ({
  url: `${BASE}${path}`, status: 200, title: 'Shop', loadMs: 120, consoleErrors: [], failedRequests: [], overflowX: false, a11y: [],
  elements: links(2), pageHeight: 800, viewportHeight: 800, colors: ['#111111', '#ffffff'], ...over,
});
const REPORT = {
  target: 'shop',
  visits: [
    { observation: page('/'), allowedActions: 1 },
    { observation: page('/products', { elements: links(80), colors: ['#111111', '#ffd400'] }), allowedActions: 1, from: '/', action: { verb: 'follow', selector: 'a:nth-of-type(1)' } },
  ],
};

async function withTarget(a: TestApp, target: Record<string, unknown> = {}): Promise<string> {
  const token = await a.login();
  expect((await a.ui('/ui/api/ui-audit', { targets: [{ name: 'shop', baseUrl: BASE, ...target }] }, { token })).status).toBe(200);
  return token;
}

describe('advisor plugins in the UI audit loop (issue #3293)', () => {
  it('the default designer reports on a busy, yellow page, once per finding; a calm page gets no advisor finding', async () => {
    const a = await boot();
    const token = await withTarget(a);
    const r = await a.ui<{ findings: number; newFindings: number }>('/ui/api/ui-audit/slices', REPORT, { token });
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ findings: 2, newFindings: 2 });
    const found = a.user(ADMIN_ID).store.signals.withPrefix('ui-audit:shop:advisor:');
    expect(found.map((s) => s.summary).sort()).toEqual(['UI audit: advisor designer on /products', 'UI audit: advisor designer on /products']);
    const texts = found.map((s) => s.payload.text ?? '').join('\n');
    expect(texts).toMatch(/^Rule: compact-lists$/m);
    expect(texts).toMatch(/^Rule: avoid-colors$/m);
    expect(texts).toMatch(/^Problem: /m);
    expect(texts).toMatch(/^Why it confuses: /m);
    expect(texts).toMatch(/^Alternative: /m);
    expect(texts).toMatch(/^Concept first: /m);
    expect(texts).not.toContain('x.com');
    expect(found.every((s) => s.trust === 'pending')).toBe(true);

    expect((await a.ui('/ui/api/ui-audit/slices', REPORT, { token })).body).toMatchObject({ findings: 2, newFindings: 0 });
  });

  it('a target that names no advisor gets no advisor finding, and neither does a hopper whose plugins config has none', async () => {
    const a = await boot();
    const token = await withTarget(a, { advisors: [] });
    expect((await a.ui('/ui/api/ui-audit/slices', REPORT, { token })).body).toMatchObject({ findings: 0 });

    const b = await boot({ version: 1, executors: [{ name: 'test', plugin: 'test' }], jobSources: [], advisors: [] });
    const t2 = await withTarget(b);
    expect((await b.ui('/ui/api/ui-audit/slices', REPORT, { token: t2 })).body).toMatchObject({ findings: 0 });
  });
});
