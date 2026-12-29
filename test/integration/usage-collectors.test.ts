// Usage pull part 6 (issue #3076): the usage collectors. A fixture collector — a custom usage source plugin whose instance can
// `collect`, loaded from the plugin dir like any custom plugin — is listed at GET /api/usage/collectors; an admin turns it on;
// its calls since its watermark become usage events of no job that the usage pull, the usage stats and the usage metrics
// read with no change to their handlers; a second collect starts at the watermark, also after a restart (a new runner reads
// it back from the events); a failure is recorded once and keeps the watermark. Counts and identifiers only. Real daemon and
// database.
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { UsagePullSettings } from '../../src/domain/usage-pull-settings.ts';
import type { PulledEvent, UsagePullView, UsageStatsView } from '../../src/domain/usage-stats.ts';
import { createUsageCollectors, type UsageCollectorView } from '../../src/engine/usage-collectors.ts';
import { startTestApp, tempDbPath, type TestApp } from '../support/app.ts';
import { rawRequest } from '../support/http.ts';

const FIXTURE = join(import.meta.dirname, '..', 'plugins', 'fixture-usage-collector', 'index.js');

const apps: TestApp[] = [];
const cleanups: (() => void)[] = [];
afterEach(async () => {
  for (const a of apps.splice(0)) await a.stop();
  for (const c of cleanups.splice(0)) c();
});

/** A daemon with the fixture collector installed in its plugin dir and configured as usage source `billing`. */
async function boot(): Promise<{ a: TestApp; token: string; dir: string }> {
  const db = tempDbPath();
  cleanups.push(db.cleanup);
  const plugin = join(dirname(db.dbPath), 'plugins', 'fixture-collector');
  mkdirSync(plugin, { recursive: true, mode: 0o700 });
  writeFileSync(join(plugin, 'index.js'), `export { default } from ${JSON.stringify(FIXTURE)};\n`, { mode: 0o600 });
  const dir = mkdtempSync(join(dirname(db.dbPath), 'collector-'));
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
  const a = await startTestApp({ dbPath: db.dbPath, plugins: { usageSources: [{ name: 'billing', plugin: 'fixture-collector', options: { dir } }] } });
  apps.push(a);
  return { a, token: await a.login(), dir };
}

const call = (id: string, at: string, model = 'claude-opus-5-5', extra: Record<string, unknown> = {}) => ({
  id, at, model, input: 100, output: 20, cacheRead: 300, cacheWrite: 0, durationMs: 400, harness: 'claude-code', provider: 'anthropic', account: 'org-billing', ...extra,
});
const ago = (ms: number) => new Date(Date.now() - ms).toISOString();
const setCalls = (dir: string, calls: unknown[]) => writeFileSync(join(dir, 'calls.json'), JSON.stringify(calls));
const asked = (dir: string): (string | null)[] => JSON.parse(readFileSync(join(dir, 'asked.json'), 'utf8')) as (string | null)[];
const collectors = async (a: TestApp) => (await a.api<{ collectors: UsageCollectorView[] }>('GET', '/api/usage/collectors')).body.collectors;
const pulled = async (a: TestApp, after = '0') => (await a.api<UsagePullView>('GET', `/api/usage/pull?after=${after}`)).body;

describe('usage collectors (issue #3076 part 6)', () => {
  it('lists the fixture collector, collects it once on, and the usage pull, stats and metrics read its events', async () => {
    const { a, token, dir } = await boot();
    expect(await collectors(a)).toEqual([{ name: 'billing', on: false }]);
    const set = (c: Record<string, unknown>) => a.ui<UsagePullSettings & { error?: string }>('/ui/api/usage-pull-settings', { collectors: c }, { token });
    expect((await set({ on: ['has space'] })).status).toBe(400);
    expect((await set({ intervalSeconds: 5 })).status).toBe(400);

    const old = ago(40 * 86_400_000), t1 = ago(3_600_000), t2 = ago(3_000_000);
    // One call is older than the lookback, one has a model that is no identifier: neither is kept.
    setCalls(dir, [call('old-1', old), call('c1', t1), call('c2', t2, 'claude-haiku-4-5', { status: 'error', retries: 2, harness: 'Not A Harness' }), call('bad', t2, 'has space')]);
    const rt = a.user();
    await rt.usageCollectors.stop(); // the runtime's own timer stays out of it
    const r = await set({ on: ['billing'], intervalSeconds: 60, lookbackDays: 30 });
    expect(r.status).toBe(200);
    expect(r.body.collectors).toEqual({ on: ['billing'], intervalSeconds: 60, lookbackDays: 30 });

    let now = new Date();
    const clock = { now: () => now };
    const make = () => createUsageCollectors({ store: rt.store, clock, logger: { warn: () => {} }, sources: () => rt.host.usageSources() });
    const first = make();
    await first.check();
    expect(asked(dir)).toEqual([null]);
    const page = await pulled(a);
    expect(page.events.map((e: PulledEvent) => [e.id, e.jobId, e.session, e.source, e.harness, e.model])).toEqual([
      ['c1', '', 'collector:billing', 'collector', 'claude-code', 'claude-opus-5-5'],
      ['c2', '', 'collector:billing', 'collector', 'collector', 'claude-haiku-4-5'],
    ]);
    expect(page.events[0]).toMatchObject({ provider: 'anthropic', account: 'org-billing', durationMs: 400, input: 100, output: 20, cacheRead: 300 });
    expect(page.events[0]).not.toHaveProperty('costUsd');
    expect(JSON.stringify(page.events)).not.toContain('has space');
    expect((await a.events('types=usage_collector.collected')).map((e) => e.data)).toEqual([{ collector: 'billing', calls: 3, kept: 2, watermark: t2, more: false }]);

    const stats = (await a.api<UsageStatsView>('GET', '/api/usage/stats?range=day&groupBy=harness')).body;
    const byHarness = Object.fromEntries(stats.rows.map((x) => [x.group.harness, x]));
    expect(byHarness['claude-code']).toMatchObject({ requests: { calls: 1, jobs: 0 }, tokens: { input: 100 }, latency: { p95Ms: 400 } });
    expect(byHarness.collector).toMatchObject({ requests: { calls: 1, jobs: 0 }, errors: { errors: 1, retriedCalls: 1 } });
    expect((await rawRequest(a.url, { path: '/api/usage/metrics' })).text).toMatch(/harness="collector"/);
    expect(await collectors(a)).toEqual([{ name: 'billing', on: true, watermark: t2, lastCollectedAt: expect.any(String), lastCalls: 3, lastKept: 2 }]);

    // Not due before the interval; then a new call after the watermark only.
    const t3 = ago(60_000);
    setCalls(dir, [call('c1', t1), call('c2', t2), call('c3', t3)]);
    await first.check();
    expect(asked(dir)).toEqual([null]);
    now = new Date(now.getTime() + 61_000);
    await first.check();
    expect(asked(dir)).toEqual([null, t2]);
    const next = await pulled(a, page.watermark);
    expect(next.events.map((e) => e.id)).toEqual(['c3']);

    // A restart: a new runner reads the watermark back from the events; nothing is kept twice.
    const again = make();
    await again.check();
    expect(asked(dir).at(-1)).toBe(t3);
    expect((await pulled(a, next.watermark)).events).toEqual([]);
    expect((await pulled(a)).events).toHaveLength(3);
  });

  it('a failed collect is recorded once and keeps the watermark; off, it is not collected', async () => {
    const { a, token, dir } = await boot();
    const t1 = ago(3_600_000);
    setCalls(dir, [call('c1', t1)]);
    const rt = a.user();
    await rt.usageCollectors.stop();
    expect((await a.ui('/ui/api/usage-pull-settings', { collectors: { on: ['billing'], intervalSeconds: 10 } }, { token })).status).toBe(200);
    let now = new Date();
    const runner = createUsageCollectors({ store: rt.store, clock: { now: () => now }, logger: { warn: () => {} }, sources: () => rt.host.usageSources() });
    await runner.check();
    writeFileSync(join(dir, 'fail'), '');
    for (let i = 0; i < 2; i++) { now = new Date(now.getTime() + 11_000); await runner.check(); }
    expect((await a.events('types=usage_collector.failed')).map((e) => e.data)).toEqual([{ collector: 'billing', error: 'the export is not there' }]);
    expect(await collectors(a)).toEqual([{ name: 'billing', on: true, watermark: t1, lastCollectedAt: expect.any(String), lastCalls: 1, lastKept: 1, lastFailedAt: expect.any(String), lastError: 'the export is not there' }]);
    expect(asked(dir)).toEqual([null, t1, t1]);

    rmSync(join(dir, 'fail'));
    now = new Date(now.getTime() + 11_000);
    await runner.check();
    expect((await collectors(a))[0]).not.toHaveProperty('lastError');

    expect((await a.ui('/ui/api/usage-pull-settings', { collectors: { on: [] } }, { token })).status).toBe(200);
    now = new Date(now.getTime() + 11_000);
    await runner.check();
    expect(asked(dir)).toHaveLength(4);
    expect((await pulled(a)).events.map((e) => e.id)).toEqual(['c1']);
  });
});
