// Issue #3164 part 8: alert adapters through the real daemon. A `signed-webhook` job source with `format: pagerduty` (or
// `sentry`) takes the provider's own deliveries, signed with the secret the provider made, which an admin sets (never
// answered back). An incident triggered is kept as a pending Signal with its service and incident links; a resolve is
// skipped; the same event again is the kept one.
import { createHmac } from 'node:crypto';
import { afterEach, describe, expect, it } from 'vitest';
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
  const jobSources = [
    { name: 'pd', plugin: 'signed-webhook', options: { executor: 'test', pollSeconds: 3600, format: 'pagerduty' } },
    { name: 'own', plugin: 'signed-webhook', options: { executor: 'test', pollSeconds: 3600 } },
  ];
  t = await startTestApp({ dbPath: db.dbPath, plugins: { machines: lanes(1), jobSources }, seams: { waitingRoom: 'wait' } });
  return { a: t, token: await t.login() };
}

const SECRET = 'pagerduty-made-this-secret-0123456789';
const triggered = { event: { id: '01DEN', event_type: 'incident.triggered', resource_type: 'incident', data: { id: 'PGR0VU2', number: 42, title: 'Checkout is down', html_url: 'https://acme.pagerduty.com/incidents/PGR0VU2', urgency: 'high', service: { id: 'PSVC', summary: 'Checkout API' } } } };

function deliver(a: TestApp, payload: unknown, secret = SECRET) {
  const body = JSON.stringify(payload);
  return rawRequest(a.url, {
    method: 'POST', path: '/signals/webhook/pd', body,
    headers: { 'content-type': 'application/json', 'x-pagerduty-signature': `v1=${createHmac('sha256', secret).update(body).digest('hex')}` },
  });
}

describe('alert formats of a signed webhook (issue #3164 part 8)', () => {
  it('an admin sets the provider\'s secret; an incident triggered is a pending Signal, once; a resolve is skipped', async () => {
    const { a, token } = await boot();
    const view = (await a.api<{ webhooks: { source: string; format: string; header: string; secretFrom: string }[] }>('GET', '/api/waiting-room/signal-webhooks')).body.webhooks;
    expect(view).toEqual(expect.arrayContaining([
      expect.objectContaining({ source: 'pd', format: 'pagerduty', header: 'x-pagerduty-signature', secretFrom: 'provider' }),
      expect.objectContaining({ source: 'own', format: 'hopper', header: 'x-hopper-signature-256', secretFrom: 'hopper' }),
    ]));
    // The provider makes this secret: the hopper does not, and the hopper's own is never set by hand.
    expect((await a.ui('/ui/api/waiting-room/signal-webhooks', { source: 'pd', action: 'make' }, { token })).status).toBe(400);
    expect((await a.ui('/ui/api/waiting-room/signal-webhooks', { source: 'own', action: 'set', value: SECRET }, { token })).status).toBe(400);
    expect((await a.ui('/ui/api/waiting-room/signal-webhooks', { source: 'pd', action: 'set' }, { token })).status).toBe(400);
    const set = await a.ui<Record<string, unknown>>('/ui/api/waiting-room/signal-webhooks', { source: 'pd', action: 'set', value: SECRET }, { token });
    expect(set.status).toBe(200);
    expect(set.body).toMatchObject({ source: 'pd', secret: { set: true } });
    expect(JSON.stringify(set.body)).not.toContain(SECRET);

    expect((await deliver(a, triggered, 'not-it')).status).toBe(401);
    expect((await deliver(a, triggered)).status).toBe(202);
    expect((await deliver(a, triggered)).status).toBe(200);
    const resolved = await deliver(a, { event: { ...triggered.event, id: '01DEO', event_type: 'incident.resolved' } });
    expect(resolved.status).toBe(200);
    expect(JSON.parse(resolved.text)).toMatchObject({ skipped: expect.stringContaining('incident.resolved') });

    const kept = (await a.api<{ signals: IntakeSignal[] }>('GET', '/api/waiting-room/signals')).body.signals;
    expect(kept).toHaveLength(1);
    expect(kept[0]).toMatchObject({
      key: 'signed-webhook:pd:01DEN', source: 'pd', summary: 'PagerDuty #42: Checkout is down', trust: 'pending',
      links: [{ kind: 'service', ref: 'checkout api' }, { kind: 'incident', ref: 'pagerduty:pgr0vu2' }],
      payload: { labels: ['pagerduty', 'urgency:high'] },
    });
    expect(a.user().store.jobs.getBySourceKey('signed-webhook:pd:01DEN')).toBeUndefined();
  });
});
