// Issue #3164 part 3: a signed webhook, the first signal source that is not a forge, through the real daemon. A
// `signed-webhook` job source in the plugins config takes deliveries at POST /signals/webhook/<its name>, signed with the
// signing secret an admin made (answered once, sealed in the vault). Each delivery is kept as a pending Signal, once per
// its id; it makes no job until a person approves its request card in Intake, and then one job, of the approved text.
import { createHmac } from 'node:crypto';
import { afterEach, describe, expect, it } from 'vitest';
import type { IntakeOutcome } from '../../src/domain/intake.ts';
import type { IntakeSignal } from '../../src/domain/signals.ts';
import { lanes, startTestApp, tempDbPath, type TestApp } from '../support/app.ts';
import { rawRequest } from '../support/http.ts';

let t: TestApp | undefined;
let cleanup: (() => void) | undefined;
afterEach(async () => {
  await t?.stop();
  t = undefined;
  cleanup?.();
});

async function boot(): Promise<{ a: TestApp; token: string }> {
  const db = tempDbPath();
  cleanup = db.cleanup;
  const jobSources = [{ name: 'alerts', plugin: 'signed-webhook', options: { executor: 'test', pollSeconds: 3600 } }];
  t = await startTestApp({ dbPath: db.dbPath, plugins: { machines: lanes(1), jobSources }, seams: { waitingRoom: 'wait' } });
  return { a: t, token: await t.login() };
}

const sign = (secret: string, body: string) => `sha256=${createHmac('sha256', secret).update(body).digest('hex')}`;

function deliver(a: TestApp, o: { body: unknown; secret?: string; signature?: string | null; source?: string }) {
  const body = typeof o.body === 'string' ? o.body : JSON.stringify(o.body);
  const signature = o.signature === undefined ? sign(o.secret ?? '', body) : o.signature;
  return rawRequest(a.url, {
    method: 'POST', path: `/signals/webhook/${o.source ?? 'alerts'}`, body,
    headers: { 'content-type': 'application/json', ...(signature === null ? {} : { 'x-hopper-signature-256': signature }) },
  });
}

const alert = { id: 'alarm-1', title: 'Checkout errors above 5%', body: 'The checkout service fails one call in twenty.', links: [{ kind: 'service', ref: 'Checkout' }, { kind: 'incident', ref: 'INC-7' }], labels: ['hopper:hot'], repo: 'octo/shop' };
const signals = async (a: TestApp) => (await a.api<{ signals: IntakeSignal[] }>('GET', '/api/waiting-room/signals')).body.signals;
const intake = async (a: TestApp) => (await a.api<{ sources: { name: string; detail: { intake?: IntakeOutcome[] } }[] }>('GET', '/api/sources')).body.sources.find((s) => s.name === 'alerts')!.detail.intake ?? [];

async function makeSecret(a: TestApp, token: string): Promise<string> {
  const r = await a.ui<{ generatedSecret: string; secret: { set: boolean } }>('/ui/api/waiting-room/signal-webhooks', { source: 'alerts', action: 'make' }, { token });
  expect(r.status).toBe(200);
  expect(r.body.secret.set).toBe(true);
  return r.body.generatedSecret;
}

describe('signed webhooks (issue #3164 part 3)', () => {
  it('takes nothing until the secret is made; then keeps a delivery once as a pending Signal, and makes no job', async () => {
    const { a, token } = await boot();
    expect((await deliver(a, { body: alert })).status).toBe(404);
    expect((await a.api('GET', '/api/waiting-room/signal-webhooks')).body).toMatchObject({ webhooks: [{ source: 'alerts', path: '/signals/webhook/alerts', header: 'x-hopper-signature-256', secret: { set: false } }] });
    expect((await a.ui('/ui/api/waiting-room/signal-webhooks', { source: 'nope', action: 'make' }, { token })).status).toBe(404);
    const secret = await makeSecret(a, token);
    expect(JSON.stringify((await a.api('GET', '/api/waiting-room/signal-webhooks')).body)).not.toContain(secret);

    const first = await deliver(a, { body: alert, secret });
    expect(first.status).toBe(202);
    const again = await deliver(a, { body: alert, secret });
    expect(again.status).toBe(200);
    expect(JSON.parse(again.text)).toMatchObject({ signal: JSON.parse(first.text).signal, replayed: true });

    const kept = await signals(a);
    expect(kept).toHaveLength(1);
    expect(kept[0]).toMatchObject({
      key: 'signed-webhook:alerts:alarm-1', sourceType: 'signed-webhook', source: 'alerts', summary: alert.title, trust: 'pending', hot: true, jobIds: [],
      links: [{ kind: 'repo', ref: 'octo/shop' }, { kind: 'service', ref: 'checkout' }, { kind: 'incident', ref: 'inc-7' }],
      provenance: { author: 'signed-webhook:alerts' },
    });
    expect(a.user().store.jobs.getBySourceKey('signed-webhook:alerts:alarm-1')).toBeUndefined();
  });

  it('refuses a wrong or missing signature, and a body that is no delivery', async () => {
    const { a, token } = await boot();
    const secret = await makeSecret(a, token);
    expect((await deliver(a, { body: alert, secret: 'not-it' })).status).toBe(401);
    expect((await deliver(a, { body: alert, signature: null })).status).toBe(401);
    expect((await deliver(a, { body: '{nope', secret })).status).toBe(400);
    expect((await deliver(a, { body: { id: 'x' }, secret })).status).toBe(400);
    expect((await deliver(a, { body: alert, secret, source: 'other' })).status).toBe(404);
    expect(await signals(a)).toEqual([]);
  });

  it('a person approves its request card: one job of the Signal, made once; a decline makes none', async () => {
    const { a, token } = await boot();
    const secret = await makeSecret(a, token);
    await deliver(a, { body: alert, secret });
    await deliver(a, { body: { ...alert, id: 'alarm-2', title: 'Disk full', labels: [] }, secret });
    await a.sync();
    const cards = await intake(a);
    const card = cards.find((c) => c.key === 'signed-webhook:alerts:alarm-1')!;
    expect(card).toMatchObject({ action: 'approve', group: 'request', request: { title: alert.title, body: alert.body } });
    const other = cards.find((c) => c.key === 'signed-webhook:alerts:alarm-2')!;

    expect((await a.ui('/ui/api/sources/alerts/intake', { kind: 'approve', keys: [card.key], hash: 'f'.repeat(64) }, { token })).body).toMatchObject({ done: [] });
    expect((await a.ui('/ui/api/sources/alerts/intake', { kind: 'approve', keys: [card.key], hash: card.request!.hash }, { token })).body).toMatchObject({ done: [card.key] });
    expect((await a.ui('/ui/api/sources/alerts/intake', { kind: 'decline', keys: [other.key], hash: other.request!.hash }, { token })).body).toMatchObject({ done: [other.key] });
    await a.sync();

    const job = a.user().store.jobs.getBySourceKey(card.key)!;
    expect(job).toBeDefined();
    expect(job.source).toMatchObject({ kind: 'signed-webhook', source: 'alerts', origin: 'approved', repo: 'octo/shop' });
    expect(JSON.stringify(job.spec.payload)).toContain(alert.body);
    expect(a.user().store.jobs.getBySourceKey(other.key)).toBeUndefined();
    const kept = await signals(a);
    expect(kept.find((s) => s.key === card.key)).toMatchObject({ trust: 'approved', jobIds: [job.id] });
    expect(kept.find((s) => s.key === other.key)).toMatchObject({ trust: 'declined', jobIds: [] });
    await a.sync(); // offered once: no second job
    expect(a.user().store.jobs.idsOfItem(card.key)).toHaveLength(1);
    const types = a.user().store.events.recent(200, ['source.request_opened', 'source.request_approved', 'source.request_declined']).map((e) => `${e.type} ${String(e.data.key)}`);
    expect(types).toEqual(expect.arrayContaining([`source.request_opened ${card.key}`, `source.request_approved ${card.key}`, `source.request_declined ${other.key}`]));
  });
});
