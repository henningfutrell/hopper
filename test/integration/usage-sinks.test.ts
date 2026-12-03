// Usage pull part 3 (issue #3076): the usage sinks. An admin adds one, which names a webhook subscription and the query of
// the usage stats or the usage pull; a bad one is refused. Send now and the sends at its due time POST the answer, as the
// API answers the same query, signed with the subscription's secret; a pull sink sends only the events after its watermark,
// which it reads back from its events (as after a restart); quiet hours hold a send; a failed send is tried again, then
// recorded. Real daemon and database; the receiver a real loopback server.
import { afterEach, describe, expect, it } from 'vitest';
import type { UsageEvent } from '../../src/domain/usage-events.ts';
import { createUsageSinks } from '../../src/engine/usage-sinks.ts';
import type { UsageSinksView } from '../../src/http/ui/usage-sinks.ts';
import { rawRequest } from '../support/http.ts';
import { startReceiver, type Receiver } from '../support/receiver.ts';
import { startTestApp, tempDbPath, type TestApp } from '../support/app.ts';
import { ENTERED, KEY, signatureOf } from '../support/webhooks.ts';

const apps: TestApp[] = [];
const receivers: Receiver[] = [];
const cleanups: (() => void)[] = [];
afterEach(async () => {
  for (const a of apps.splice(0)) await a.stop();
  for (const r of receivers.splice(0)) await r.close();
  for (const c of cleanups.splice(0)) c();
});

async function boot(): Promise<{ a: TestApp; token: string; rx: Receiver }> {
  const db = tempDbPath();
  cleanups.push(db.cleanup);
  const a = await startTestApp({ dbPath: db.dbPath, secrets: { HOPPER_MASTER_KEY: KEY } });
  apps.push(a);
  const rx = await startReceiver();
  receivers.push(rx);
  const token = await a.login();
  expect((await a.ui('/ui/api/webhooks', { action: 'add', name: 'warehouse', url: rx.url, events: ['update.failed'], secret: ENTERED }, { token })).status).toBe(200);
  return { a, token, rx };
}

const event = (jobId: string, id: string, model: string, at: string): UsageEvent => ({
  jobId, session: 's1', id, at, readAt: at, harness: 'claude-code', source: 'log', model, input: 100, output: 10, cacheRead: 300, cacheWrite: 100, durationMs: 200,
});

async function seed(a: TestApp): Promise<string> {
  const job = await a.pull({ op: 'echo' }, { title: 'Fix the cart', repo: 'acme/shop' });
  const at = new Date(Date.now() - 3_600_000).toISOString();
  a.user().store.usageEvents.add([event(job.id, 'r1', 'claude-opus-5-5', at), event(job.id, 'r2', 'claude-opus-5-5', at), event(job.id, 'r3', 'claude-haiku-4-5', at)]);
  return job.id;
}

const sink = (more: Record<string, unknown> = {}) => ({ name: 'models', webhook: 'warehouse', read: 'stats', query: 'range=day&groupBy=model', format: 'csv', everyMinutes: 60, ...more });

describe('usage sinks (issue #3076 part 3)', () => {
  it('an admin adds, changes and removes a sink, each an event; a bad sink is refused', async () => {
    const { a, token } = await boot();
    const r = await a.ui<UsageSinksView>('/ui/api/usage-sinks', sink(), { token });
    expect(r.status).toBe(200);
    expect(r.body.sinks).toEqual([{ name: 'models', on: true, webhook: 'warehouse', read: 'stats', query: 'range=day&groupBy=model', format: 'csv', everyMinutes: 60, retries: 3 }]);
    expect((await a.events('types=usage_sink.changed')).at(-1)!.data).toMatchObject({ name: 'models', to: { webhook: 'warehouse' } });
    expect((await a.api<UsageSinksView>('GET', '/api/usage-sinks')).body.sinks).toHaveLength(1);

    for (const [bad, why] of [
      [{ webhook: 'nowhere' }, 'no webhook subscription'], [{ query: 'format=json' }, 'names format'], [{ query: 'grain=year' }, 'grain'],
      [{ read: 'pull', query: 'after=10' }, 'names after'], [{ everyMinutes: 1 }, 'everyMinutes'], [{ name: 'Bad Name' }, 'name'],
      [{ quietHours: { from: '22:00', to: '22:00', timeZone: 'UTC' } }, 'quiet hours'],
    ] as const) {
      const refused = await a.ui<{ error: string }>('/ui/api/usage-sinks', sink(bad), { token });
      expect(refused.status, JSON.stringify(bad)).toBe(400);
      expect(refused.body.error).toContain(why);
    }

    expect((await a.ui<UsageSinksView>('/ui/api/usage-sinks', sink({ on: false }), { token })).body.sinks[0]!.on).toBe(false);
    expect((await a.events('types=usage_sink.changed')).at(-1)!.data).toMatchObject({ from: { on: true }, to: { on: false } });
    expect((await a.ui<UsageSinksView>('/ui/api/usage-sinks/remove', { name: 'models' }, { token })).body.sinks).toEqual([]);
    expect((await a.events('types=usage_sink.changed')).at(-1)!.data).not.toHaveProperty('to');
    expect((await a.ui('/ui/api/usage-sinks/remove', { name: 'models' }, { token })).status).toBe(404);
  });

  it('Send now posts the answer the API gives for the same query, signed with the subscription secret', async () => {
    const { a, token, rx } = await boot();
    await seed(a);
    await a.ui('/ui/api/usage-sinks', sink({ on: false }), { token }); // off: the runtime's own timer sends nothing meanwhile
    const r = await a.ui<{ ok: boolean; rows: number; status: number }>('/ui/api/usage-sinks/send', { name: 'models' }, { token });
    expect(r.body).toEqual({ ok: true, rows: 2, status: 200 });
    const got = rx.received[0]!;
    expect(got.headers['content-type']).toContain('text/csv');
    expect(got.headers['x-hopper-event']).toBe('usage_sink.export');
    expect(got.headers['x-hopper-sink']).toBe('models');
    expect(got.headers['x-hopper-signature']).toBe(signatureOf(ENTERED, got));
    const api = await rawRequest(a.url, { path: '/api/usage/stats?range=day&groupBy=model&format=csv' });
    expect(got.body).toBe(api.text);
    expect(got.body).toContain('claude-opus-5-5');
    expect((await a.events('types=usage_sink.sent')).at(-1)!.data).toMatchObject({ sink: 'models', rows: 2, status: 200, by: expect.any(String) });
    expect((await a.api<UsageSinksView>('GET', '/api/usage-sinks')).body.sinks[0]!.last).toMatchObject({ ok: true, rows: 2, status: 200 });
    expect((await a.ui('/ui/api/usage-sinks/send', { name: 'other' }, { token })).status).toBe(404);
  });

  it('a pull sink sends only the events after its watermark, read back from its events', async () => {
    const { a, token, rx } = await boot();
    const jobId = await seed(a);
    await a.ui('/ui/api/usage-sinks', sink({ name: 'events', on: false, read: 'pull', query: 'limit=2', format: 'ndjson' }), { token });
    const send = async () => (await a.ui<Record<string, unknown>>('/ui/api/usage-sinks/send', { name: 'events' }, { token })).body;
    expect(await send()).toMatchObject({ ok: true, rows: 2 });
    expect(await send()).toMatchObject({ ok: true, rows: 1 });
    expect(await send()).toEqual({ ok: true, empty: true });
    expect(rx.received).toHaveLength(2);
    const lines = rx.received.map((g) => g.body.trim().split('\n').map((l) => JSON.parse(l) as Record<string, unknown>));
    expect(lines.flat().filter((l) => 'id' in l).map((l) => l.id)).toEqual(['r1', 'r2', 'r3']);
    expect(lines[0]!.at(-1)).toMatchObject({ more: true });

    a.user().store.usageEvents.add([event(jobId, 'r4', 'claude-opus-5-5', new Date().toISOString())]);
    expect(await send()).toMatchObject({ ok: true, rows: 1 });
    expect(rx.received[2]!.body).toContain('"r4"');
    expect(rx.received[2]!.headers['x-hopper-watermark']).toBe((await a.events('types=usage_sink.sent')).at(-1)!.data.watermark);
  });

  it('sends at each due time, not twice for one, not in quiet hours; a failed send is tried again, then recorded', async () => {
    const { a, token, rx } = await boot();
    await seed(a);
    let now = new Date('2026-12-03T10:00:30.000Z');
    const rt = a.user(), clock = { now: () => now };
    await rt.usageSinks.stop(); // the runtime's own sends, on the real clock, stay out of it
    const sinks = createUsageSinks({ store: rt.store, clock, logger: { warn: () => {} }, outbound: rt.outbound, secretOf: () => ENTERED, owner: () => 'admin' });
    // The range of this query is fixed, so the clock may be anywhere.
    const day = (d: number) => new Date(Date.now() + d * 86_400_000).toISOString().slice(0, 10);
    await a.ui('/ui/api/usage-sinks', sink({ query: `from=${day(-2)}&to=${day(2)}&groupBy=model`, everyMinutes: 60, retries: 1, quietHours: { from: '22:00', to: '06:00', timeZone: 'UTC' } }), { token });

    await sinks.check();
    expect(rx.received).toHaveLength(1);
    expect(rx.received[0]!.headers['x-hopper-due']).toBe('2026-12-03T10:00:00.000Z');
    now = new Date('2026-12-03T10:59:00.000Z');
    await sinks.check();
    expect(rx.received).toHaveLength(1);
    now = new Date('2026-12-03T11:00:05.000Z');
    await sinks.check();
    expect(rx.received).toHaveLength(2);
    now = new Date('2026-12-03T23:00:05.000Z'); // quiet
    await sinks.check();
    expect(rx.received).toHaveLength(2);

    // No secret to sign with: the send fails, is tried again after 30 seconds, then recorded.
    const noSecret = () => { throw new Error('no signing secret'); };
    const failing = createUsageSinks({ store: rt.store, clock, logger: { warn: () => {} }, outbound: rt.outbound, secretOf: noSecret, owner: () => 'admin' });
    now = new Date('2026-12-04T07:00:05.000Z');
    await failing.check();
    expect(await a.events('types=usage_sink.failed')).toHaveLength(0);
    now = new Date('2026-12-04T07:00:20.000Z');
    await failing.check();
    expect(await a.events('types=usage_sink.failed')).toHaveLength(0);
    now = new Date('2026-12-04T07:00:40.000Z');
    await failing.check();
    expect((await a.events('types=usage_sink.failed')).at(-1)!.data).toMatchObject({ sink: 'models', due: '2026-12-04T07:00:00.000Z', attempts: 2, error: 'no signing secret' });
    now = new Date('2026-12-04T07:30:00.000Z');
    await failing.check();
    expect(await a.events('types=usage_sink.failed')).toHaveLength(1);
    expect(rx.received.map((g) => g.headers['x-hopper-due'])).toEqual(['2026-12-03T10:00:00.000Z', '2026-12-03T11:00:00.000Z']);
  });
});
