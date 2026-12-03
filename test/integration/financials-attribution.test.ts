// The financials by attribution (issue #3022 part 5): GET /api/usage/financials groups by user, project, tag, provider,
// harness and billing mode, each summing to the same total; `project` filters to one project's work; the rows, the total
// and the drill down keep the billed cost apart from the equivalent. Real daemon and database.
import { afterEach, describe, expect, it } from 'vitest';
import type { FinancialsView } from '../../src/domain/financials.ts';
import { startTestApp, tempDbPath, type TestApp } from '../support/app.ts';

const apps: TestApp[] = [];
const cleanups: (() => void)[] = [];
afterEach(async () => {
  for (const a of apps.splice(0)) await a.stop();
  for (const c of cleanups.splice(0)) c();
});

async function boot(): Promise<TestApp> {
  const db = tempDbPath();
  cleanups.push(db.cleanup);
  const a = await startTestApp({ dbPath: db.dbPath });
  apps.push(a);
  return a;
}

const use = (model: string, input: number, at: string) => ({ models: [{ model, turns: 1, input, output: 0, cacheRead: 0, cacheWrite: 0 }], first: at, last: at });
const keys = (v: FinancialsView) => v.rows.map((r) => r.key).sort();
const sum = (v: FinancialsView) => v.rows.reduce((s, r) => s + r.costUsd, 0);

describe('GET /api/usage/financials by attribution (issue #3022 part 5)', () => {
  it('groups by user, project, tag, provider, harness and billing mode, filters by project, and keeps the billed cost apart', async () => {
    const a = await boot();
    const at = new Date(Date.now() - 3_600_000).toISOString();
    const shop = await a.pull({ op: 'echo' }, { title: 'Fix the cart', repo: 'acme/shop-web' });
    const odd = await a.pull({ op: 'echo' }, { title: 'Tidy up', repo: 'someone/else', labels: ['project:moonshot', 'team:lab'] });
    const { store } = a.user();
    store.settings.setUsageAttribution({ projects: [{ name: 'storefront', repos: ['acme/*'], tags: { team: 'web' } }], labels: true });
    store.settings.setUsagePricing({ prices: [], accounts: [{ account: 'api@example.test', mode: 'api-key' }] });
    store.tokenLedger.put(shop.id, 's1', use('claude-opus-5-5', 1_000_000, at), { readAt: at, account: 'api@example.test' });
    store.tokenLedger.put(odd.id, 's2', use('claude-sonnet-5-5', 1_000_000, at), { readAt: at, account: 'seat@example.test' });

    const all = (await a.api<FinancialsView>('GET', '/api/usage/financials?range=week')).body;
    expect(all.total.cost.billedUsd).toBeGreaterThan(0);
    expect(all.total.cost.billedUsd).toBeLessThan(all.total.cost.equivalentUsd);
    for (const by of ['user', 'project', 'tag&tag=team', 'provider', 'harness', 'billing_mode']) {
      const v = (await a.api<FinancialsView>('GET', `/api/usage/financials?range=week&by=${by}`)).body;
      expect([by, sum(v)]).toEqual([by, expect.closeTo(all.total.costUsd, 9)]);
    }
    const project = (await a.api<FinancialsView>('GET', '/api/usage/financials?range=week&by=project')).body;
    expect(keys(project)).toEqual(['moonshot', 'storefront']);
    expect(keys((await a.api<FinancialsView>('GET', '/api/usage/financials?range=week&by=tag&tag=team')).body)).toEqual(['lab', 'web']);
    expect((await a.api<FinancialsView>('GET', '/api/usage/financials?range=week&by=user')).body.rows).toHaveLength(1);
    const modes = (await a.api<FinancialsView>('GET', '/api/usage/financials?range=week&by=billing_mode')).body.rows;
    expect(modes.map((r) => [r.key, r.cost.billedUsd > 0])).toEqual(expect.arrayContaining([['api-key', true], ['subscription', false]]));
    // A tag group needs its tag key.
    expect((await a.api('GET', '/api/usage/financials?range=week&by=tag')).status).toBe(400);

    // One project's work only; its drill down keeps the billed cost.
    const store1 = (await a.api<FinancialsView>('GET', '/api/usage/financials?range=week&project=storefront')).body;
    expect(keys(store1)).toEqual(['acme/shop-web']);
    expect(store1.total.cost.billedUsd).toBeCloseTo(store1.total.cost.equivalentUsd, 9);
    const drill = (await a.api<FinancialsView>('GET', '/api/usage/financials?range=week&by=project&key=storefront')).body.jobs!;
    expect(drill.map((j) => [j.jobId, j.cost.billedUsd > 0])).toEqual([[shop.id, true]]);

    const csv = await (await fetch(`${a.url}/api/usage/financials?range=week&by=billing_mode&format=csv`)).text();
    expect(csv.split('\n')[0]).toContain(',equivalentUsd,billedUsd,');
  });
});
