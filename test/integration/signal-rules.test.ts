// Issue #3164 part 4: Signal rules through the real daemon. An admin sets the rules (live, no restart). A rule that approves
// takes a signed webhook's matching Signal in place of a person, and records it as the hopper's approval by that rule; a
// hot rule gives the job the waiting room's fast path; a wait tag still holds it; a Signal no rule approves still waits.
import { createHmac } from 'node:crypto';
import { afterEach, describe, expect, it } from 'vitest';
import type { IntakeSignal } from '../../src/domain/signals.ts';
import type { RoomEntry } from '../../src/domain/waiting-room.ts';
import { lanes, startTestApp, tempDbPath, type TestApp } from '../support/app.ts';
import { rawRequest } from '../support/http.ts';

let t: TestApp | undefined;
let cleanup: (() => void) | undefined;
afterEach(async () => {
  await t?.stop();
  t = undefined;
  cleanup?.();
});

async function boot(): Promise<{ a: TestApp; token: string; secret: string }> {
  const db = tempDbPath();
  cleanup = db.cleanup;
  const jobSources = [{ name: 'alerts', plugin: 'signed-webhook', options: { executor: 'test', pollSeconds: 3600 } }];
  t = await startTestApp({ dbPath: db.dbPath, plugins: { machines: lanes(1), jobSources }, seams: { waitingRoom: 'wait' } });
  const token = await t.login();
  const r = await t.ui<{ generatedSecret: string }>('/ui/api/waiting-room/signal-webhooks', { source: 'alerts', action: 'make' }, { token });
  return { a: t, token, secret: r.body.generatedSecret };
}

function deliver(a: TestApp, secret: string, body: unknown) {
  const text = JSON.stringify(body);
  return rawRequest(a.url, {
    method: 'POST', path: '/signals/webhook/alerts', body: text,
    headers: { 'content-type': 'application/json', 'x-hopper-signature-256': `sha256=${createHmac('sha256', secret).update(text).digest('hex')}` },
  });
}

const rules = [
  { name: 'sev1-approve', scope: 'source', target: 'alerts', labels: ['sev1'], approve: true, hot: false },
  { name: 'incident-hot', links: ['incident'], approve: false, hot: true },
];
const alert = (id: string, o: Record<string, unknown> = {}) => ({ id, title: `Alert ${id}`, body: 'Checkout fails.', labels: ['sev1'], links: [{ kind: 'incident', ref: `INC-${id}` }], ...o });
const signals = async (a: TestApp) => (await a.api<{ signals: IntakeSignal[] }>('GET', '/api/waiting-room/signals')).body.signals;
const room = async (a: TestApp) => (await a.api<{ jobs: RoomEntry[] }>('GET', '/api/waiting-room')).body.jobs;

describe('Signal rules (issue #3164 part 4)', () => {
  it('an admin sets the rules; a bad rule is refused', async () => {
    const { a, token } = await boot();
    expect((await a.api('GET', '/api/waiting-room/signal-rules')).body).toEqual({ rules: [], defaults: { rules: [] } });
    expect((await a.ui('/ui/api/waiting-room/signal-rules', { rules: [{ name: 'all', approve: true, hot: false }] }, { token })).status).toBe(400);
    expect((await a.ui('/ui/api/waiting-room/signal-rules', { rules }, { token })).status).toBe(200);
    expect((await a.api('GET', '/api/waiting-room/signal-rules')).body).toMatchObject({ rules });
    expect(a.user().store.events.recent(20, ['signal_rules.changed'])[0]?.data).toMatchObject({ rules: 2, approve: 1, hot: 1 });
  });

  it('a rule approves a matching Signal: one job, no person; a hot rule lets it past the room; a wait tag still holds it', async () => {
    const { a, token, secret } = await boot();
    expect((await a.ui('/ui/api/waiting-room/signal-rules', { rules }, { token })).status).toBe(200);
    expect((await deliver(a, secret, alert('1'))).status).toBe(202);
    expect((await deliver(a, secret, alert('2', { labels: ['sev1', 'hopper:wait'] }))).status).toBe(202);
    expect((await deliver(a, secret, alert('3', { labels: ['sev3'] }))).status).toBe(202);
    await a.sync();

    const store = a.user().store;
    const one = store.jobs.getBySourceKey('signed-webhook:alerts:1')!, two = store.jobs.getBySourceKey('signed-webhook:alerts:2')!;
    expect(one.source).toMatchObject({ origin: 'approved' });
    expect(one.roomHot).toBe('incident-hot');
    expect(two.roomHot).toBe('incident-hot');
    expect(store.jobs.getBySourceKey('signed-webhook:alerts:3')).toBeUndefined();

    const kept = await signals(a);
    expect(kept.find((s) => s.key.endsWith(':1'))).toMatchObject({ trust: 'approved', hot: true, jobIds: [one.id] });
    expect(kept.find((s) => s.key.endsWith(':3'))).toMatchObject({ trust: 'pending', hot: true, jobIds: [] });
    const approved = store.events.recent(50, ['source.request_auto_approved']).map((e) => e.data);
    expect(approved).toEqual(expect.arrayContaining([expect.objectContaining({ key: 'signed-webhook:alerts:1', rule: 'signal-rule', actor: 'sev1-approve' })]));

    const entries = await room(a);
    expect(entries.find((e) => e.jobId === one.id)?.kind ?? 'review').toBe('review');
    expect(entries.find((e) => e.jobId === two.id)).toMatchObject({ kind: 'wait-tag', reason: expect.stringContaining('Signal rule incident-hot') });
    await a.sync(); // offered once
    expect(store.jobs.idsOfItem('signed-webhook:alerts:1')).toHaveLength(1);
  });
});
