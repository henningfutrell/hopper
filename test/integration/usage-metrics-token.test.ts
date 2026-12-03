// Usage pull part 4 (issue #3076): the metrics token. An admin mints it (an event, the token shown once, only its hash kept); a
// scraper reads the usage metrics with it across the LAN, with no session; it reads nothing else; a new one replaces the old;
// a revoke ends it; and on loopback the metrics can need a token too. Real daemon and database; OpenFGA a double at its port.
import { afterEach, describe, expect, it } from 'vitest';
import type { UsageEvent } from '../../src/domain/usage-events.ts';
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

async function boot(dbPath?: string): Promise<TestApp> {
  if (dbPath === undefined) {
    const db = tempDbPath();
    cleanups.push(db.cleanup);
    dbPath = db.dbPath;
  }
  const a = await startTestApp({
    dbPath, secrets: { HOPPER_MASTER_KEY: KEY }, env: { HOPPER_LAN_NAMES: 'hopper', HOPPER_LAN_PEERS: '192.0.2.0/24' },
    seams: { authorizationServer: createFakeAuthorizationServer() },
  });
  apps.push(a);
  return a;
}

const get = (a: TestApp, path: string, headers: Record<string, string> = {}) => rawRequest(a.url, { path, headers });
const lan = (a: TestApp) => ({ host: `hopper:${new URL(a.url).port}` });
type Minted = { token: string; mintedAt: string; by: string };

async function seed(a: TestApp): Promise<void> {
  const job = await a.pull({ op: 'echo' }, { title: 'Fix the cart', repo: 'acme/shop' });
  const at = new Date(Date.now() - 3_600_000).toISOString();
  const e: UsageEvent = { jobId: job.id, session: 's1', id: 'r1', at, readAt: at, harness: 'claude-code', source: 'log', model: 'claude-opus-5-5', input: 100, output: 10, cacheRead: 0, cacheWrite: 0, durationMs: 100 };
  a.user().store.usageEvents.add([e]);
}

describe('usage pull part 4: the metrics token (issue #3076)', () => {
  it('an admin mints it; a scraper reads the usage metrics with it across the LAN, with no session, and nothing else', async () => {
    const a = await boot();
    const session = await a.login();
    await seed(a);
    expect((await a.api('GET', '/api/usage-pull-settings/metrics-token')).body).toEqual({ token: null });

    const minted = await a.ui<Minted>('/ui/api/usage-pull-settings/metrics-token', {}, { token: session });
    expect(minted.status).toBe(200);
    expect(minted.body.token).toMatch(/^hopper_mt_[\w-]{43}$/);
    expect((await a.api('GET', '/api/usage-pull-settings/metrics-token')).body).toEqual({ token: { mintedAt: minted.body.mintedAt, by: minted.body.by } });
    expect((await a.events('types=usage_pull.metrics_token_minted'))[0]!.data).toEqual({ by: minted.body.by, replaced: false });
    // Only its hash is kept: the token is in no setting and no event.
    expect(JSON.stringify(a.user().store.settings.getUsageMetricsToken())).not.toContain(minted.body.token);
    expect(JSON.stringify(await a.events())).not.toContain(minted.body.token);

    const bearer = { authorization: `Bearer ${minted.body.token}` };
    // Across the LAN the metrics are off until an admin turns them on, the token or not.
    expect((await get(a, '/api/usage/metrics', { ...lan(a), ...bearer })).status).toBe(404);
    await a.ui('/ui/api/usage-pull-settings', { metrics: { lan: true } }, { token: session });
    const m = await get(a, '/api/usage/metrics', { ...lan(a), ...bearer });
    expect(m.status).toBe(200);
    expect(m.text).toContain('hopper_usage_calls{harness="claude-code",model="claude-opus-5-5"');
    expect(m.text).toBe((await get(a, '/api/usage/metrics', { ...lan(a), 'x-hopper-session': session })).text);
    // It reads nothing else, and is no session: a read or a write elsewhere is refused.
    for (const path of ['/api/usage/stats', '/api/usage/pull', '/api/jobs', '/api/usage-pull-settings']) {
      expect((await get(a, path, { ...lan(a), ...bearer })).status, path).toBe(401);
      expect((await get(a, path, bearer)).status, `${path} on loopback`).toBe(401);
    }
    const write = await rawRequest(a.url, { method: 'POST', path: '/ui/api/usage-pull-settings', headers: { ...bearer, 'content-type': 'application/json' }, body: JSON.stringify({ pageSize: 5 }) });
    expect(write.status).toBe(401);
    expect((await get(a, '/api/usage/metrics', { ...lan(a), authorization: 'Bearer hopper_mt_wrong' })).status).toBe(401);
  });

  it('a new token replaces the old, a revoke ends it, and a person who is no admin does neither', async () => {
    const db = tempDbPath();
    cleanups.push(db.cleanup);
    let a = await boot(db.dbPath);
    const session = await a.login();
    await a.ui('/ui/api/usage-pull-settings', { metrics: { lan: true } }, { token: session });
    const first = (await a.ui<Minted>('/ui/api/usage-pull-settings/metrics-token', {}, { token: session })).body;
    const second = (await a.ui<Minted>('/ui/api/usage-pull-settings/metrics-token', {}, { token: session })).body;
    expect((await a.events('types=usage_pull.metrics_token_minted')).map((e) => (e.data as { replaced: boolean }).replaced).sort()).toEqual([false, true]);
    expect((await get(a, '/api/usage/metrics', { ...lan(a), authorization: `Bearer ${first.token}` })).status).toBe(401);
    expect((await get(a, '/api/usage/metrics', { ...lan(a), authorization: `Bearer ${second.token}` })).status).toBe(200);

    // Kept across a restart.
    await a.stop(); apps.splice(apps.indexOf(a), 1);
    a = await boot(db.dbPath);
    const again = await a.login();
    expect((await get(a, '/api/usage/metrics', { ...lan(a), authorization: `Bearer ${second.token}` })).status).toBe(200);

    expect((await a.ui('/ui/api/usage-pull-settings/metrics-token')).status).toBe(403);
    expect((await a.ui('/ui/api/usage-pull-settings/metrics-token/revoke')).status).toBe(403);
    expect((await a.ui('/ui/api/usage-pull-settings/metrics-token/revoke', {}, { token: again })).body).toEqual({ token: null });
    expect((await a.events('types=usage_pull.metrics_token_revoked'))).toHaveLength(1);
    expect((await get(a, '/api/usage/metrics', { ...lan(a), authorization: `Bearer ${second.token}` })).status).toBe(401);
    expect((await a.ui('/ui/api/usage-pull-settings/metrics-token/revoke', {}, { token: again })).status).toBe(404);
  });

  it('on loopback the usage metrics need a token or a session only when an admin says so', async () => {
    const a = await boot();
    const session = await a.login();
    expect((await get(a, '/api/usage/metrics')).status).toBe(200);
    const minted = (await a.ui<Minted>('/ui/api/usage-pull-settings/metrics-token', {}, { token: session })).body;
    await a.ui('/ui/api/usage-pull-settings', { metrics: { tokenOnLoopback: true } }, { token: session });
    expect((await a.api('GET', '/api/usage-pull-settings')).body).toMatchObject({ metrics: { tokenOnLoopback: true } });
    expect((await get(a, '/api/usage/metrics')).status).toBe(401);
    expect((await get(a, '/api/usage/metrics', { authorization: `Bearer ${minted.token}` })).status).toBe(200);
    expect((await get(a, '/api/usage/metrics', { 'x-hopper-session': session })).status).toBe(200);
  });
});
