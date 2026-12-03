// Usage pull part 5 (issue #3076): the usage OTLP export. An admin turns it on with an OTLP base URL (a bad one, or on with
// none, is refused). Each interval the usage stats go to `<url>/v1/metrics` as OTLP gauges with the numbers and labels of the
// usage metrics, and the usage events kept since the last export to `<url>/v1/logs` as log records, a batch a request; the
// watermark is read back from its events (as after a restart); a failure is recorded once and the events are sent again.
// Counts and identifiers only. Real daemon and database; the collector a real loopback server.
import { afterEach, describe, expect, it } from 'vitest';
import type { UsageEvent } from '../../src/domain/usage-events.ts';
import { createUsageOtlp } from '../../src/engine/usage-otlp.ts';
import type { UsagePullSettings } from '../../src/domain/usage-pull-settings.ts';
import { rawRequest } from '../support/http.ts';
import { startReceiver, type Receiver } from '../support/receiver.ts';
import { startTestApp, tempDbPath, type TestApp } from '../support/app.ts';
import { KEY } from '../support/webhooks.ts';

const apps: TestApp[] = [];
const receivers: Receiver[] = [];
const cleanups: (() => void)[] = [];
afterEach(async () => {
  for (const a of apps.splice(0)) await a.stop();
  for (const r of receivers.splice(0)) await r.close();
  for (const c of cleanups.splice(0)) c();
});

async function boot(): Promise<{ a: TestApp; token: string }> {
  const db = tempDbPath();
  cleanups.push(db.cleanup);
  const a = await startTestApp({ dbPath: db.dbPath, secrets: { HOPPER_MASTER_KEY: KEY } });
  apps.push(a);
  return { a, token: await a.login() };
}

async function collector(status = 200): Promise<{ rx: Receiver; base: string }> {
  const rx = await startReceiver(status);
  receivers.push(rx);
  return { rx, base: rx.url.replace(/\/hook$/, '') };
}

const event = (jobId: string, id: string, model: string, at: string): UsageEvent => ({
  jobId, session: 's1', id, at, readAt: at, harness: 'claude-code', source: 'log', model, input: 100, output: 10, cacheRead: 300, cacheWrite: 100, durationMs: 200,
});

type Attr = { key: string; value: { stringValue?: string; intValue?: string | number; doubleValue?: number } };
type Point = { attributes: Attr[]; asDouble?: number; asInt?: string };
type MetricsBody = { resourceMetrics: { scopeMetrics: { scope: { name: string }; metrics: { name: string; gauge: { dataPoints: Point[] } }[] }[] }[] };
type LogsBody = { resourceLogs: { scopeLogs: { logRecords: { eventName: string; attributes: Attr[]; body?: unknown }[] }[] }[] };

const attrs = (a: Attr[]): Record<string, unknown> => Object.fromEntries(a.map((x) => [x.key, x.value.stringValue ?? (x.value.intValue !== undefined ? Number(x.value.intValue) : x.value.doubleValue)]));
const metric = (b: MetricsBody, name: string) => b.resourceMetrics[0]!.scopeMetrics[0]!.metrics.find((m) => m.name === name)!;
const logRecords = (rx: Receiver) => rx.received.filter((r) => r.path === '/v1/logs').flatMap((r) => (JSON.parse(r.body) as LogsBody).resourceLogs[0]!.scopeLogs[0]!.logRecords);

describe('usage OTLP export (issue #3076 part 5)', () => {
  it('an admin turns it on; a bad URL, or on with no URL or no signal, is refused', async () => {
    const { a, token } = await boot();
    const set = (otlp: Record<string, unknown>) => a.ui<UsagePullSettings & { error?: string }>('/ui/api/usage-pull-settings', { otlp }, { token });
    expect((await set({ on: true })).body.error).toContain('needs a URL');
    expect((await set({ on: true, url: 'http://c:4318', signals: [] })).body.error).toContain('needs a signal');
    expect((await set({ url: 'http://u:p@c:4318' })).status).toBe(400);
    expect((await set({ intervalSeconds: 5 })).status).toBe(400);
    const r = await set({ on: true, url: 'http://collector:4318/', intervalSeconds: 120, batchSize: 500 });
    expect(r.status).toBe(200);
    expect(r.body.otlp).toEqual({ on: true, url: 'http://collector:4318', signals: ['metrics', 'logs'], intervalSeconds: 120, batchSize: 500 });
    expect((await a.events('types=usage_pull.settings_changed')).at(-1)!.data).toMatchObject({ from: { otlp: { on: false } }, to: { otlp: { on: true, url: 'http://collector:4318' } } });
    expect((await a.api<UsagePullSettings>('GET', '/api/usage-pull-settings')).body.otlp.on).toBe(true);
  });

  it('exports the usage metrics as gauges and the usage events as log records, after a watermark read back from its events', async () => {
    const { a, token } = await boot();
    const { rx, base } = await collector();
    const job = await a.pull({ op: 'echo' }, { title: 'Fix the cart', repo: 'acme/shop' });
    const at = new Date(Date.now() - 3_600_000).toISOString();
    const rt = a.user();
    rt.store.usageEvents.add([event(job.id, 'r1', 'claude-opus-5-5', at), event(job.id, 'r2', 'claude-opus-5-5', at), event(job.id, 'r3', 'claude-haiku-4-5', at)]);
    await rt.usageOtlp.stop(); // the runtime's own export, on the real clock, stays out of it
    expect((await a.ui('/ui/api/usage-pull-settings', { otlp: { on: true, url: base, batchSize: 2, intervalSeconds: 60 } }, { token })).status).toBe(200);
    let now = new Date();
    const clock = { now: () => now };
    const make = () => createUsageOtlp({ store: rt.store, clock, logger: { warn: () => {} }, outbound: rt.outbound, owner: () => 'admin' });

    const otlp = make();
    await otlp.check();
    expect(rx.received.map((r) => r.path)).toEqual(['/v1/metrics', '/v1/logs', '/v1/logs']);
    expect(rx.received[0]!.headers['content-type']).toBe('application/json');
    expect(rx.received[0]!.headers.authorization).toBeUndefined();

    // The same numbers as the usage metrics' Prometheus text, by model.
    const body = JSON.parse(rx.received[0]!.body) as MetricsBody;
    expect(body.resourceMetrics[0]!.scopeMetrics[0]!.scope.name).toBe('hopper.usage');
    const calls = Object.fromEntries(metric(body, 'hopper_usage_calls').gauge.dataPoints.map((p) => [attrs(p.attributes).model, p.asDouble ?? Number(p.asInt)]));
    expect(calls).toEqual({ 'claude-opus-5-5': 2, 'claude-haiku-4-5': 1 });
    const text = (await rawRequest(a.url, { path: '/api/usage/metrics' })).text;
    expect(text).toMatch(/hopper_usage_calls\{harness="claude-code",model="claude-opus-5-5",[^}]*\} 2\n/);
    const input = metric(body, 'hopper_usage_tokens').gauge.dataPoints.map((p) => attrs(p.attributes)).find((l) => l.model === 'claude-opus-5-5' && l.kind === 'input');
    expect(input).toMatchObject({ harness: 'claude-code', model: 'claude-opus-5-5', kind: 'input' });
    expect(metric(body, 'hopper_usage_window_seconds').gauge.dataPoints[0]!.asDouble).toBe(86_400);

    // The events, a batch of 2 a request, each a record with the pull's columns and no body.
    const records = logRecords(rx);
    expect(records.map((r) => attrs(r.attributes).id)).toEqual(['r1', 'r2', 'r3']);
    expect(records[0]!.eventName).toBe('hopper.usage_event');
    expect(records.every((r) => r.body === undefined || JSON.stringify(r.body) === "{}")).toBe(true); // no body: no text of a prompt or an answer
    expect(attrs(records[0]!.attributes)).toMatchObject({ jobId: job.id, model: 'claude-opus-5-5', input: 100, repository: 'acme/shop', harness: 'claude-code' });
    const exported = await a.events('types=usage_otlp.exported');
    expect(exported.map((e) => e.data)).toMatchObject([{ signal: 'logs', events: 2, more: true, status: 200 }, { signal: 'logs', events: 1, more: false }]);

    // Not due again before the interval.
    now = new Date(now.getTime() + 30_000);
    await otlp.check();
    expect(rx.received).toHaveLength(3);

    // A restart: a new export reads the watermark back and sends only the new event.
    rt.store.usageEvents.add([event(job.id, 'r4', 'claude-opus-5-5', new Date().toISOString())]);
    now = new Date(now.getTime() + 60_000);
    await make().check();
    expect(rx.received.map((r) => r.path).slice(3)).toEqual(['/v1/metrics', '/v1/logs']);
    expect(logRecords(rx).map((r) => attrs(r.attributes).id)).toEqual(['r1', 'r2', 'r3', 'r4']);
  });

  it('a failure is recorded once, and the events are sent again when the collector answers', async () => {
    const { a, token } = await boot();
    const down = await collector(503), up = await collector();
    const job = await a.pull({ op: 'echo' }, { title: 'Fix the cart', repo: 'acme/shop' });
    const rt = a.user();
    rt.store.usageEvents.add([event(job.id, 'r1', 'claude-opus-5-5', new Date().toISOString())]);
    await rt.usageOtlp.stop();
    await a.ui('/ui/api/usage-pull-settings', { otlp: { on: true, url: down.base, signals: ['logs'] } }, { token });
    let now = new Date();
    const otlp = createUsageOtlp({ store: rt.store, clock: { now: () => now }, logger: { warn: () => {} }, outbound: rt.outbound, owner: () => 'admin' });

    await otlp.check();
    now = new Date(now.getTime() + 61_000);
    await otlp.check();
    expect(down.rx.received.map((r) => r.path)).toEqual(['/v1/logs', '/v1/logs']);
    expect((await a.events('types=usage_otlp.failed')).map((e) => e.data)).toEqual([{ signal: 'logs', error: 'HTTP 503', status: 503 }]);
    expect(await a.events('types=usage_otlp.exported')).toHaveLength(0);

    await a.ui('/ui/api/usage-pull-settings', { otlp: { url: up.base } }, { token });
    now = new Date(now.getTime() + 61_000);
    await otlp.check();
    expect(up.rx.received.map((r) => r.path)).toEqual(['/v1/logs']);
    expect(logRecords(up.rx).map((r) => attrs(r.attributes).id)).toEqual(['r1']);
  });
});
