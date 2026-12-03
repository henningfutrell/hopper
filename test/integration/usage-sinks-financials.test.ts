// Issue #3022 part 12: the scheduled financials summary, a usage sink that reads the financials. It sends the financials as
// they stood at its due time, so a daily sink of `range=day` sends the day that just ended and a monthly one of
// `range=month` the month that just ended; the body is what `GET /api/usage/financials` answers for the same query at that
// time. A financials sink takes JSON or CSV only. Real daemon and database; the receiver a real loopback server.
import { afterEach, describe, expect, it } from 'vitest';
import type { FinancialsView } from '../../src/domain/financials.ts';
import { financialsQuery } from '../../src/domain/financials-query.ts';
import { financialsOf } from '../../src/engine/financials.ts';
import { createUsageSinks } from '../../src/engine/usage-sinks.ts';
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

const use = (model: string, input: number, output: number) => ({ model, turns: 1, input, output, cacheRead: 0, cacheWrite: 0 });
const sink = (more: Record<string, unknown> = {}) => ({ name: 'summary', webhook: 'warehouse', read: 'financials', query: 'range=day&by=model', format: 'json', everyMinutes: 1440, ...more });

async function seed(a: TestApp, rows: [string, number][]): Promise<void> {
  const job = await a.pull({}, { repo: 'octo/shed', number: 1, title: 'Paint the shed' });
  rows.forEach(([last, output], i) => a.user().store.tokenLedger.put(job.id, `s${i}`, { models: [use('claude-opus-5-5', 1000, output)], last }, { readAt: last }));
}

describe('a financials usage sink (issue #3022 part 12)', () => {
  it('sends the day that just ended at 00:00 UTC, as the financials read answers it then', async () => {
    const { a, token, rx } = await boot();
    await seed(a, [['2026-12-02T10:00:00.000Z', 2000], ['2026-12-03T00:00:10.000Z', 50_000]]);
    expect((await a.ui('/ui/api/usage-sinks', sink(), { token })).status).toBe(200);
    const rt = a.user();
    await rt.usageSinks.stop(); // the runtime's own sends, on the real clock, stay out of it
    let now = new Date('2026-12-03T00:00:30.000Z');
    const sinks = createUsageSinks({ store: rt.store, clock: { now: () => now }, logger: { warn: () => {} }, outbound: rt.outbound, secretOf: () => ENTERED, owner: () => 'admin' });

    await sinks.check();
    expect(rx.received).toHaveLength(1);
    const got = rx.received[0]!;
    expect(got.headers['x-hopper-due']).toBe('2026-12-03T00:00:00.000Z');
    expect(got.headers['x-hopper-sink']).toBe('summary');
    expect(got.headers['x-hopper-signature']).toBe(signatureOf(ENTERED, got));
    expect(got.headers['content-type']).toContain('application/json');
    const view = JSON.parse(got.body) as FinancialsView;
    expect(view.range).toMatchObject({ from: '2026-12-02T00:00:00.000Z', to: '2026-12-03T00:00:00.000Z' });
    expect(view.total.tokens).toBe(3000);
    expect(got.body).toBe(JSON.stringify(financialsOf(rt.store, financialsQuery.parse({ range: 'day', by: 'model' }), new Date('2026-12-02T23:59:59.999Z'), 'admin')));
    expect((await a.events('types=usage_sink.sent')).at(-1)!.data).toMatchObject({ sink: 'summary', read: 'financials', rows: 1 });

    now = new Date('2026-12-03T18:00:00.000Z');
    await sinks.check();
    expect(rx.received).toHaveLength(1);
  });

  it('a monthly sink sends the month that just ended, once a month', async () => {
    const { a, token, rx } = await boot();
    await seed(a, [['2026-11-20T10:00:00.000Z', 4000], ['2026-12-10T10:00:00.000Z', 9000]]);
    expect((await a.ui('/ui/api/usage-sinks', sink({ query: 'range=month', monthly: true }), { token })).status).toBe(200);
    const rt = a.user();
    await rt.usageSinks.stop();
    let now = new Date('2026-12-01T00:01:00.000Z');
    const sinks = createUsageSinks({ store: rt.store, clock: { now: () => now }, logger: { warn: () => {} }, outbound: rt.outbound, secretOf: () => ENTERED, owner: () => 'admin' });

    await sinks.check();
    expect(rx.received.map((g) => g.headers['x-hopper-due'])).toEqual(['2026-12-01T00:00:00.000Z']);
    expect((JSON.parse(rx.received[0]!.body) as FinancialsView)).toMatchObject({ range: { from: '2026-11-01T00:00:00.000Z', to: '2026-12-01T00:00:00.000Z' }, total: { tokens: 5000 } });
    now = new Date('2026-12-31T23:00:00.000Z');
    await sinks.check();
    expect(rx.received).toHaveLength(1);
    now = new Date('2027-01-01T00:00:40.000Z');
    await sinks.check();
    expect(rx.received.map((g) => g.headers['x-hopper-due'])).toEqual(['2026-12-01T00:00:00.000Z', '2027-01-01T00:00:00.000Z']);
    expect((JSON.parse(rx.received[1]!.body) as FinancialsView).total.tokens).toBe(10_000);
  });

  it('Send now of a CSV sink posts the rows the API exports; a financials sink of NDJSON is refused', async () => {
    const { a, token, rx } = await boot();
    const day = (d: number) => new Date(Date.now() + d * 86_400_000).toISOString().slice(0, 10);
    await seed(a, [[`${day(-3)}T12:00:00.000Z`, 2000]]);
    const query = `range=custom&from=${day(-3)}&to=${day(-3)}&by=model`;
    expect((await a.ui('/ui/api/usage-sinks', sink({ on: false, query, format: 'csv' }), { token })).status).toBe(200);
    const r = await a.ui<{ ok: boolean; rows: number }>('/ui/api/usage-sinks/send', { name: 'summary' }, { token });
    expect(r.body).toMatchObject({ ok: true, rows: 1 });
    const api = await rawRequest(a.url, { path: `/api/usage/financials?${query}&format=csv` });
    expect(rx.received[0]!.body).toBe(api.text);
    expect(rx.received[0]!.headers['content-type']).toContain('text/csv');

    const refused = await a.ui<{ error: string }>('/ui/api/usage-sinks', sink({ name: 'lines', format: 'ndjson' }), { token });
    expect(refused.status).toBe(400);
    expect(refused.body.error).toContain('json or csv');
  });
});
