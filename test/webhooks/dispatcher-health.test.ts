// Issue #3346: the dispatcher signs in the subscription's signing mode, keeps each attempt in its health — failing after
// three failures in a row, `webhook.delivery_failing` once, and `webhook.delivery_recovered` at the first that goes through
// after —, and Send test answers the first characters of the receiver's answer and changes no health.
import { createHmac } from 'node:crypto';
import { afterEach, describe, expect, it } from 'vitest';
import { createWebhookDispatcher } from '../../src/webhooks/index.ts';
import { createOutbound, createOutboundGuard } from '../../src/outbound/index.ts';
import { createFakeStore, type FakeStore } from './fakeStore.ts';
import { startReceiver, type Receiver, type Responder } from './receiver.ts';

const clock = { now: () => new Date() };
let receiver: Receiver | undefined;
let fake: FakeStore;
let stopFn: (() => Promise<void>) | undefined;

afterEach(async () => {
  await stopFn?.();
  stopFn = undefined;
  await receiver?.close();
  receiver = undefined;
});

async function until(cond: () => boolean, ms = 5000): Promise<void> {
  const end = Date.now() + ms;
  while (!cond()) {
    if (Date.now() > end) throw new Error('timeout waiting for condition');
    await new Promise((r) => setTimeout(r, 5));
  }
}

async function setup(respond: Responder, o: { maxAttempts?: number } = {}) {
  fake = createFakeStore();
  const outbound = createOutbound({ guard: createOutboundGuard({ clock, logger: { info: () => undefined, warn: () => undefined } }), clock, log: { add: () => {}, list: () => [], prune: () => 0 } });
  const dispatcher = createWebhookDispatcher({ store: fake.store, clock, secretOf: () => 'shh', outbound, baseMs: 10, sweepMs: 10, ...o });
  stopFn = async () => { await dispatcher.stop(); outbound.stop(); };
  receiver = await startReceiver(respond);
  return dispatcher;
}

const events = () => fake.store.events.since(0, 1000);
const ofType = (t: string) => events().filter((e) => e.type === t);

describe('signing modes in the dispatcher', () => {
  it('a github subscription is signed with X-Hub-Signature-256 of the body, and no x-hopper-signature', async () => {
    const d = await setup((_n, res) => { res.statusCode = 200; res.end(); });
    const sub = fake.subscribe({ url: receiver!.url, events: ['job.queued'] });
    sub.signing = { mode: 'github' };
    d.start();
    fake.append('job.queued');
    await until(() => receiver!.received.length === 1);
    const got = receiver!.received[0]!;
    expect(got.headers['x-hub-signature-256']).toBe(`sha256=${createHmac('sha256', 'shh').update(got.body).digest('hex')}`);
    expect(got.headers['x-hopper-signature']).toBeUndefined();
    expect(got.headers['x-hopper-delivery']).toEqual(expect.any(String));
  });
});

describe('delivery health', () => {
  it('three 401s in a row: failing, one webhook.delivery_failing; a delivery that goes through: recovered', async () => {
    let refuse = true;
    const d = await setup((_n, res) => { res.statusCode = refuse ? 401 : 200; res.end(); }, { maxAttempts: 4 });
    const sub = fake.subscribe({ name: 'rx', url: receiver!.url, events: ['job.queued'] });
    d.start();
    fake.append('job.queued');
    await until(() => fake.deliveries()[0]?.status === 'failed');
    expect(sub.health).toEqual({ failures: 4, failing: true });
    expect(ofType('webhook.delivery_failing').map((e) => e.data)).toEqual([{ subscription: 'rx', failures: 3, statusCode: 401, error: 'HTTP 401' }]);
    refuse = false;
    fake.append('job.queued');
    await until(() => ofType('webhook.delivery_recovered').length === 1);
    expect(ofType('webhook.delivery_recovered')[0]!.data).toEqual({ subscription: 'rx', failures: 4 });
    expect(sub.health).toEqual({ failures: 0, failing: false });
  });

  it('Send test answers the receiver\'s status and the first 500 characters of its answer; it changes no health', async () => {
    const d = await setup((_n, res) => { res.statusCode = 401; res.end(`bad signature ${'x'.repeat(2000)}`); });
    fake.subscribe({ name: 'rx', url: receiver!.url, events: ['job.queued'] });
    const r = (await d.test('rx'))!;
    expect(r).toMatchObject({ ok: false, status: 401, detail: 'HTTP 401' });
    expect(r.body).toMatch(/^bad signature x+$/);
    expect(r.body).toHaveLength(500);
    expect(fake.store.webhooks.list()[0]!.health).toBeUndefined();
  });
});
