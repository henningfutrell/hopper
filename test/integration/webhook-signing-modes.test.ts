// Issue #3346: a subscription signs in its signing mode, so a receiver that takes only that scheme takes its deliveries; a
// subscription a receiver refuses again and again is failing within one retry cycle (`webhook.delivery_failing`, its health
// on GET /api/webhooks); Send test answers the receiver's status and the first characters of its answer.
import { createHmac, timingSafeEqual } from 'node:crypto';
import { createServer, type IncomingHttpHeaders } from 'node:http';
import { afterEach, describe, expect, it } from 'vitest';
import type { TestApp } from '../support/app.ts';
import { edit, ENTERED, list, nextDelivery, subOf, useWebhookApp } from '../support/webhooks.ts';
import type { Receiver } from '../support/receiver.ts';
import { waitFor } from '../support/wait.ts';

const { start } = useWebhookApp();
const closers: (() => Promise<void>)[] = [];
afterEach(async () => { for (const c of closers.splice(0)) await c(); });

const same = (a: string, b: string) => a.length === b.length && timingSafeEqual(Buffer.from(a), Buffer.from(b));
const hmac = (key: string | Buffer, text: string, enc: 'hex' | 'base64' = 'hex') => createHmac('sha256', key).update(text).digest(enc);

/** Each scheme as a receiver of it checks it, written apart from the hopper's signer: true takes the delivery. */
const SCHEMES: Record<string, (h: IncomingHttpHeaders, body: string) => boolean> = {
  bearer: (h) => same(String(h.authorization ?? ''), `Bearer ${ENTERED}`),
  github: (h, body) => same(String(h['x-hub-signature-256'] ?? ''), `sha256=${hmac(ENTERED, body)}`),
  'standard-webhooks': (h, body) => {
    const id = String(h['webhook-id']), ts = String(h['webhook-timestamp']);
    const want = `v1,${hmac(Buffer.from(ENTERED, 'base64'), `${id}.${ts}.${body}`, 'base64')}`;
    return String(h['webhook-signature'] ?? '').split(' ').some((s) => same(s, want));
  },
  stripe: (h, body) => {
    const parts = Object.fromEntries(String(h['x-sig'] ?? '').split(',').map((p) => p.split('=') as [string, string]));
    return !!parts.t && same(parts.v1 ?? '', hmac(ENTERED, `${parts.t}.${body}`));
  },
};

/** A loopback receiver that takes only the deliveries `takes` passes; else 401 with a reason. */
async function schemeReceiver(takes: (h: IncomingHttpHeaders, body: string) => boolean): Promise<Receiver> {
  const received: Receiver['received'] = [];
  const server = createServer((req, res) => {
    let body = '';
    req.setEncoding('utf8');
    req.on('data', (c) => (body += c));
    req.on('end', () => {
      const ok = takes(req.headers, body);
      if (ok) received.push({ headers: req.headers, body, path: req.url ?? '' });
      res.statusCode = ok ? 200 : 401;
      res.end(ok ? 'ok' : 'invalid signature');
    });
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const close = () => new Promise<void>((r) => { server.closeAllConnections(); server.close(() => r()); });
  closers.push(close);
  return { url: `http://127.0.0.1:${(server.address() as { port: number }).port}/hook`, received, close };
}

const failing = (a: TestApp) => a.user().store.events.since(0, 100_000).filter((e) => e.type === 'webhook.delivery_failing');

describe('signing modes: a receiver of that scheme only takes the deliveries', () => {
  for (const [mode, takes] of Object.entries(SCHEMES)) {
    it(mode, async () => {
      const { a, token } = await start();
      const rx = await schemeReceiver(takes);
      const signing = mode === 'stripe' ? { mode, header: 'X-Sig' } : { mode };
      const r = await edit(a, token, { action: 'add', name: 'rx', url: rx.url, events: ['job.finished'], secret: ENTERED, signing });
      expect(r.status).toBe(200);
      expect(subOf(r.body, 'rx').signing).toEqual(signing);
      const got = await nextDelivery(a, rx);
      expect(JSON.parse(got.body)).toMatchObject({ type: 'job.finished' });
      expect(subOf(await list(a), 'rx').health).toMatchObject({ failures: 0, failing: false, lastDeliveredAt: expect.any(String) });
    });
  }

  it('an edit changes the mode, from the next delivery', async () => {
    const { a, token } = await start();
    const rx = await schemeReceiver(SCHEMES.github!);
    await edit(a, token, { action: 'add', name: 'rx', url: rx.url, events: ['job.finished'], secret: ENTERED });
    expect((await edit(a, token, { action: 'edit', name: 'rx', signing: { mode: 'github' } })).status).toBe(200);
    await nextDelivery(a, rx);
  });

  it('refused: an unknown mode, a header for a mode but stripe, bearer over http to another host', async () => {
    const { a, token } = await start();
    const add = (signing: unknown, url = 'http://127.0.0.1:1/h') => edit(a, token, { action: 'add', name: 'x', url, events: ['*'], signing });
    expect((await add({ mode: 'hmac' })).status).toBe(400);
    expect((await add({ mode: 'github', header: 'X-Sig' })).status).toBe(400);
    expect((await add({ mode: 'stripe', header: 'bad header' })).status).toBe(400);
    expect((await add({ mode: 'bearer' }, 'http://receiver.example/h')).body.error).toMatch(/https URL only/);
    expect((await add({ mode: 'bearer' }, 'https://receiver.example/h')).status).toBe(200);
  });
});

describe('delivery health', () => {
  it('a receiver that refuses every delivery (401): failing within one retry cycle, once, and shown on the subscription', async () => {
    const { a, token } = await start();
    const rx = await schemeReceiver(SCHEMES.bearer!);
    await edit(a, token, { action: 'add', name: 'rx', url: rx.url, events: ['job.finished'], secret: ENTERED }); // hopper mode: refused
    const job = await a.pull({ op: 'echo' });
    await a.waitForStatus(job.id, 'finished');
    await waitFor(() => failing(a).length === 1 || undefined);
    const sub = a.user().store.webhooks.list().find((s) => s.name === 'rx')!;
    expect(failing(a)[0]!.data).toEqual({ subscription: 'rx', failures: 3, statusCode: 401, error: 'HTTP 401' });
    // Within one retry cycle: the one delivery of the job's end was still being retried, or had just failed.
    expect(a.user().store.webhooks.listDeliveries({ subscriptionId: sub.id, limit: 10 })).toHaveLength(1);
    expect(subOf(await list(a), 'rx').health).toMatchObject({ failing: true, lastStatusCode: 401, lastError: 'HTTP 401' });
  });

  it('Send test answers the receiver\'s status and its answer', async () => {
    const { a, token } = await start();
    const rx = await schemeReceiver(SCHEMES.github!);
    await edit(a, token, { action: 'add', name: 'rx', url: rx.url, events: ['job.finished'], secret: ENTERED });
    expect((await a.ui('/ui/api/webhooks/test', { name: 'rx' }, { token })).body).toEqual({ ok: false, status: 401, detail: 'HTTP 401', body: 'invalid signature' });
    await edit(a, token, { action: 'edit', name: 'rx', signing: { mode: 'github' } });
    expect((await a.ui('/ui/api/webhooks/test', { name: 'rx' }, { token })).body).toEqual({ ok: true, status: 200, detail: 'HTTP 200', body: 'ok' });
  });
});
