// Usage pull part 2 (issue #3076): the usage pull settings — the defaults of the usage stats and the usage pull, an admin's
// to change (an event), read at each read —; the usage metrics, the same numbers as the usage stats as Prometheus text, on
// loopback by default and across the LAN only when turned on; and an API token with the scope `usage:read`, which reads the
// stats, the pull and the metrics and is refused on writes. Real daemon and database; OpenFGA a double at its port.
import { afterEach, describe, expect, it } from 'vitest';
import type { UsageEvent } from '../../src/domain/usage-events.ts';
import { DEFAULT_USAGE_PULL_SETTINGS, type UsagePullSettings } from '../../src/domain/usage-pull-settings.ts';
import type { UsagePullView, UsageStatsView } from '../../src/domain/usage-stats.ts';
import { createFakeAuthorizationServer } from '../support/fake-authorization-server.ts';
import { rawRequest } from '../support/http.ts';
import { startTestApp, tempDbPath, type TestApp } from '../support/app.ts';
import { KEY } from '../support/webhooks.ts';

const apps: TestApp[] = [];
const cleanups: (() => void)[] = [];
afterEach(async () => {
  for (const a of apps.splice(0)) await a.stop();
  for (const c of cleanups.splice(0)) c();
});

async function boot(): Promise<TestApp> {
  const db = tempDbPath();
  cleanups.push(db.cleanup);
  const a = await startTestApp({
    dbPath: db.dbPath, secrets: { HOPPER_MASTER_KEY: KEY }, env: { HOPPER_LAN_NAMES: 'hopper', HOPPER_LAN_PEERS: '192.0.2.0/24' },
    seams: { authorizationServer: createFakeAuthorizationServer() },
  });
  apps.push(a);
  return a;
}

const event = (jobId: string, id: string, model: string, at: string, more: Partial<UsageEvent> = {}): UsageEvent => ({
  jobId, session: 's1', id, at, readAt: at, harness: 'claude-code', source: 'log', model, input: 100, output: 10, cacheRead: 300, cacheWrite: 100, ...more,
});
const get = (a: TestApp, path: string, headers: Record<string, string> = {}) => rawRequest(a.url, { path, headers });
const port = (a: TestApp) => new URL(a.url).port;

/** Two jobs' events, all an hour ago, so every grain holds them in one bucket. */
async function seed(a: TestApp): Promise<void> {
  const shop = await a.pull({ op: 'echo' }, { title: 'Fix the cart', repo: 'acme/shop' });
  const other = await a.pull({ op: 'echo' }, { title: 'Tidy up', repo: 'acme/other' });
  const at = new Date(Date.now() - 3_600_000).toISOString();
  a.user().store.usageEvents.add([
    event(shop.id, 'r1', 'claude-opus-5-5', at, { durationMs: 100, turn: 't1' }),
    event(shop.id, 'r2', 'claude-opus-5-5', at, { durationMs: 300, turn: 't2', status: 'error', retries: 1 }),
    event(other.id, 'r3', 'claude-haiku-4-5', at, { harness: 'codex', durationMs: 50 }),
  ]);
}

describe('usage pull part 2 (issue #3076)', () => {
  it('reads the settings; an admin changes them, the change is an event, and the stats and the pull follow them', async () => {
    const a = await boot();
    const token = await a.login();
    await seed(a);
    expect((await a.api('GET', '/api/usage-pull-settings')).body).toEqual(DEFAULT_USAGE_PULL_SETTINGS);
    expect((await a.api<UsagePullView>('GET', '/api/usage/pull')).body.followSeconds).toBe(15);

    const r = await a.ui<UsagePullSettings>('/ui/api/usage-pull-settings', { defaultGrain: 'hour', defaultFormat: 'ndjson', pageSize: 1, pageMax: 2, followSeconds: 30 }, { token });
    expect(r.status).toBe(200);
    const to = { ...DEFAULT_USAGE_PULL_SETTINGS, defaultGrain: 'hour', defaultFormat: 'ndjson', pageSize: 1, pageMax: 2, followSeconds: 30 };
    expect(r.body).toEqual(to);
    expect((await a.events('types=usage_pull.settings_changed'))[0]!.data).toMatchObject({ from: DEFAULT_USAGE_PULL_SETTINGS, to });

    // No format named: NDJSON; no limit named: one row a page; no grain named: by hour.
    const stats = await get(a, '/api/usage/stats?groupBy=model');
    expect(stats.headers['content-type']).toContain('application/x-ndjson');
    expect(stats.headers['x-hopper-next']).toBe('1');
    const row = JSON.parse(stats.text.trim()) as UsageStatsView['rows'][number];
    expect(row.bucket).toMatch(/T\d\d:00:00Z$/);
    const json = await a.api<UsageStatsView>('GET', '/api/usage/stats?format=json&groupBy=model&limit=2');
    expect(json.body).toMatchObject({ grain: 'hour', groupBy: ['model'] });
    expect(json.body.rows).toHaveLength(2);
    expect((await a.api('GET', '/api/usage/stats?format=json&limit=3')).status).toBe(400);
    const pull = await a.api<UsagePullView>('GET', '/api/usage/pull?format=json');
    expect(pull.body).toMatchObject({ watermark: expect.any(String), more: true, followSeconds: 30 });
    expect(pull.body.events).toHaveLength(1);
  });

  it('refuses a bad value, a page size above the cap, an empty change and a person who is no admin', async () => {
    const a = await boot();
    const token = await a.login();
    expect((await a.ui('/ui/api/usage-pull-settings', { followSeconds: 0 }, { token })).status).toBe(400);
    expect((await a.ui('/ui/api/usage-pull-settings', { pageSize: 20_000 }, { token })).status).toBe(400);
    expect((await a.ui('/ui/api/usage-pull-settings', { metrics: { lan: 'yes' } }, { token })).status).toBe(400);
    expect((await a.ui('/ui/api/usage-pull-settings', {}, { token })).status).toBe(400);
    expect((await a.ui('/ui/api/usage-pull-settings', { pageSize: 5 })).status).toBe(403);
    expect((await a.api('GET', '/api/usage-pull-settings')).body).toEqual(DEFAULT_USAGE_PULL_SETTINGS);
  });

  it('serves the usage metrics: the stats numbers as Prometheus text on loopback, and across the LAN only when turned on', async () => {
    const a = await boot();
    const token = await a.login();
    await seed(a);
    const m = await get(a, '/api/usage/metrics');
    expect(m.status).toBe(200);
    expect(m.headers['content-type']).toContain('text/plain; version=0.0.4');
    const stats = (await a.api<UsageStatsView>('GET', '/api/usage/stats?range=day&grain=month&groupBy=harness,model,user,project,machine')).body;
    expect(stats.rows).toHaveLength(2);
    for (const r of stats.rows) {
      const l = `harness="${r.group.harness}",model="${r.group.model}",user="${r.group.user}",project="${r.group.project}",machine="${r.group.machine}"`;
      expect(m.text).toContain(`hopper_usage_calls{${l}} ${r.requests!.calls}\n`);
      expect(m.text).toContain(`hopper_usage_tokens{${l},kind="total"} ${r.tokens!.total}\n`);
      expect(m.text).toContain(`hopper_usage_latency_milliseconds{${l},quantile="0.95"} ${r.latency!.p95Ms}\n`);
      expect(m.text).toContain(`hopper_usage_error_ratio{${l}} ${r.errors!.errorRate}\n`);
      expect(m.text).toContain(`hopper_usage_cost_usd{${l},kind="equivalent"} ${r.cost!.equivalentUsd}\n`);
    }
    expect(m.text).toContain('hopper_usage_window_seconds 86400\n');

    // Across the LAN: a session is still needed, and the metrics are off until an admin turns them on.
    const lan = { host: `hopper:${port(a)}` };
    expect((await get(a, '/api/usage/metrics', lan)).status).toBe(401);
    expect((await get(a, '/api/usage/metrics', { ...lan, 'x-hopper-session': token })).status).toBe(404);
    await a.ui('/ui/api/usage-pull-settings', { metrics: { lan: true, loopback: false } }, { token });
    expect((await get(a, '/api/usage/metrics', { ...lan, 'x-hopper-session': token })).status).toBe(200);
    expect((await get(a, '/api/usage/metrics')).status).toBe(404);
  });

  it('an API token with the scope usage:read reads the stats, the pull and the metrics, and is refused on writes and other reads', async () => {
    const a = await boot();
    const session = await a.login();
    await seed(a);
    const minted = await a.ui<{ token: string }>('/ui/api/api-tokens', { action: 'mint', label: 'usage scraper', scopes: ['usage:read'], minutes: 10 }, { token: session });
    expect(minted.status).toBe(200);
    const bearer = { authorization: `Bearer ${minted.body.token}` };
    for (const path of ['/api/usage/stats', '/api/usage/pull', '/api/usage/metrics']) expect((await get(a, path, bearer)).status, path).toBe(200);
    expect((await get(a, '/api/jobs', bearer)).status).toBe(403);
    const write = await rawRequest(a.url, { method: 'POST', path: '/ui/api/usage-pull-settings', headers: { ...bearer, 'content-type': 'application/json' }, body: JSON.stringify({ pageSize: 5 }) });
    expect(write.status).toBe(403);
    expect((await a.api('GET', '/api/usage-pull-settings')).body).toEqual(DEFAULT_USAGE_PULL_SETTINGS);
  });
});
