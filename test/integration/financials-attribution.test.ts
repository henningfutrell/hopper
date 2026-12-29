// The financials by attribution (issue #3022 part 5): GET /api/usage/financials groups by user, project, tag and harness,
// each summing to the same tokens; `project` filters to one project's work; `provider` and `billing_mode` are no groups.
// Real daemon and database.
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
const sum = (v: FinancialsView) => v.rows.reduce((s, r) => s + r.tokens, 0);

describe('GET /api/usage/financials by attribution (issue #3022 part 5)', () => {
  it('groups by user, project, tag and harness, and filters by project', async () => {
    const a = await boot();
    const at = new Date(Date.now() - 3_600_000).toISOString();
    const shop = await a.pull({ op: 'echo' }, { title: 'Fix the cart', repo: 'acme/shop-web' });
    const odd = await a.pull({ op: 'echo' }, { title: 'Tidy up', repo: 'someone/else', labels: ['project:moonshot', 'team:lab'] });
    const { store } = a.user();
    store.settings.setUsageAttribution({ projects: [{ name: 'storefront', repos: ['acme/*'], tags: { team: 'web' } }], labels: true });
    store.tokenLedger.put(shop.id, 's1', use('claude-opus-5-5', 1_000_000, at), { readAt: at, account: 'api@example.test' });
    store.tokenLedger.put(odd.id, 's2', use('claude-sonnet-5-5', 1_000_000, at), { readAt: at, account: 'seat@example.test' });

    const all = (await a.api<FinancialsView>('GET', '/api/usage/financials?range=week')).body;
    expect(all.total.tokens).toBe(2_000_000);
    for (const by of ['user', 'project', 'tag&tag=team', 'harness']) {
      const v = (await a.api<FinancialsView>('GET', `/api/usage/financials?range=week&by=${by}`)).body;
      expect([by, sum(v)]).toEqual([by, all.total.tokens]);
    }
    const project = (await a.api<FinancialsView>('GET', '/api/usage/financials?range=week&by=project')).body;
    expect(keys(project)).toEqual(['moonshot', 'storefront']);
    expect(keys((await a.api<FinancialsView>('GET', '/api/usage/financials?range=week&by=tag&tag=team')).body)).toEqual(['lab', 'web']);
    expect((await a.api<FinancialsView>('GET', '/api/usage/financials?range=week&by=user')).body.rows).toHaveLength(1);
    // A tag group needs its tag key; the price book's groups are gone.
    expect((await a.api('GET', '/api/usage/financials?range=week&by=tag')).status).toBe(400);
    for (const by of ['provider', 'billing_mode']) expect((await a.api('GET', `/api/usage/financials?range=week&by=${by}`)).status).toBe(400);

    // One project's work only, and its drill down.
    const store1 = (await a.api<FinancialsView>('GET', '/api/usage/financials?range=week&project=storefront')).body;
    expect(keys(store1)).toEqual(['acme/shop-web']);
    expect(store1.total.tokens).toBe(1_000_000);
    const drill = (await a.api<FinancialsView>('GET', '/api/usage/financials?range=week&by=project&key=storefront')).body.jobs!;
    expect(drill.map((j) => [j.jobId, j.tokens])).toEqual([[shop.id, 1_000_000]]);
  });
});
