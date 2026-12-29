// Usage attribution (issue #3021 part 2): an admin saves projects; the token ledger's reads group by user, project and
// tag, each summing to the same total as by day; a job's tokens and its usage events say its attribution. Real daemon,
// the test executor; the ledger rows are put in place.
import { afterEach, describe, expect, it } from 'vitest';
import { allTokens, type JobTokenView, type TokenRollupRow, type TokenTotals } from '../../src/domain/token-usage.ts';
import type { UsageAttributionView } from '../../src/domain/usage-attribution.ts';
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

type Rollup = { total: TokenTotals; groups: TokenRollupRow[] };
const keys = (r: Rollup) => r.groups.map((g) => g.key).sort();
const sum = (r: Rollup) => r.groups.reduce((s, g) => s + allTokens(g), 0);

describe('usage attribution', () => {
  it('saves projects, groups the ledger by user, project and tag, and says each job\'s attribution', async () => {
    const a = await boot();
    const token = await a.login();
    const at = new Date(Date.now() - 3_600_000).toISOString();
    const shop = await a.pull({ op: 'echo' }, { title: 'Fix the cart', repo: 'acme/shop-web', labels: ['environment:prod'] });
    const odd = await a.pull({ op: 'echo' }, { title: 'Tidy up', repo: 'someone/else', labels: ['project:moonshot', 'team:lab'] });
    const use = (model: string) => ({ models: [{ model, turns: 1, input: 1_000_000, output: 0, cacheRead: 0, cacheWrite: 0 }], first: at, last: at });
    a.user().store.tokenLedger.put(shop.id, 's1', use('claude-opus-5-5'), { readAt: at });
    a.user().store.tokenLedger.put(odd.id, 's2', use('claude-sonnet-5-5'), { readAt: at });

    const empty = await a.api<UsageAttributionView>('GET', '/api/usage/attribution');
    expect(empty.body.settings).toEqual({ projects: [], labels: true });
    // With no project: a repository is its own project.
    expect(keys((await a.api<Rollup>('GET', '/api/usage/tokens?by=project')).body)).toEqual(['acme/shop-web', 'moonshot']);

    const projects = [{ name: 'storefront', repos: ['acme/*'], tags: { team: 'web' } }];
    const set = await a.ui<UsageAttributionView>('/ui/api/usage/attribution', { projects }, { token });
    expect(set.status).toBe(200);
    expect(set.body.settings).toEqual({ projects, labels: true });
    expect(set.body.projects).toEqual([{ key: 'moonshot', jobs: 1, tokens: 1_000_000, configured: false }, { key: 'storefront', jobs: 1, tokens: 1_000_000, configured: true }]);
    expect((await a.events('types=usage_attribution.settings_changed'))).toHaveLength(1);

    const day = (await a.api<Rollup>('GET', '/api/usage/tokens?by=day')).body;
    for (const by of ['project', 'user', 'tag&tag=team']) {
      const r = (await a.api<Rollup>('GET', `/api/usage/tokens?by=${by}`)).body;
      expect([by, sum(r)]).toEqual([by, sum(day)]);
    }
    expect(keys((await a.api<Rollup>('GET', '/api/usage/tokens?by=project')).body)).toEqual(['moonshot', 'storefront']);
    expect(keys((await a.api<Rollup>('GET', '/api/usage/tokens?by=tag&tag=team')).body)).toEqual(['lab', 'web']);
    expect(keys((await a.api<Rollup>('GET', '/api/usage/tokens?by=tag&tag=environment')).body)).toEqual(['(unattributed)', 'prod']);
    expect((await a.api<Rollup>('GET', '/api/usage/tokens?by=user')).body.groups).toHaveLength(1);
    expect((await a.api('GET', '/api/usage/tokens?by=tag')).status).toBe(400);

    const view = (await a.api<JobTokenView>('GET', `/api/jobs/${shop.id}/tokens`)).body;
    expect(view.attribution).toMatchObject({ project: 'storefront', projectFrom: 'rule', tags: { team: 'web', environment: 'prod' } });
    expect(view.attribution?.user).not.toBe('(unattributed)');

    // The usage events carry it too, and filter by project.
    const ev = (jobId: string, id: string) => ({ id, jobId, session: 's', harness: 'claude-code' as const, source: 'log' as const, model: 'claude-opus-5-5', at, readAt: at, input: 1, output: 1, cacheRead: 0, cacheWrite: 0 });
    a.user().store.usageEvents.add([ev(shop.id, 'r1'), ev(odd.id, 'r2')]);
    type Events = { events: { id: string; attribution: { project: string; tags: Record<string, string> } }[] };
    const events = (await a.api<Events>('GET', '/api/usage/events?project=storefront')).body.events;
    expect(events.map((e) => [e.id, e.attribution.project, e.attribution.tags.team])).toEqual([['r1', 'storefront', 'web']]);

    // Labels off: the project label no longer counts.
    expect((await a.ui('/ui/api/usage/attribution', { labels: false }, { token })).status).toBe(200);
    expect(keys((await a.api<Rollup>('GET', '/api/usage/tokens?by=project')).body)).toEqual(['someone/else', 'storefront']);
    // Two projects of one name are refused.
    expect((await a.ui('/ui/api/usage/attribution', { projects: [{ name: 'a' }, { name: 'a' }] }, { token })).status).toBe(400);
  });
});
