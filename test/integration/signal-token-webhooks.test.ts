// Issue #3164 part 9: token formats through the real daemon. A `signed-webhook` job source with `format: cloudwatch` takes
// CloudWatch alarm events from an EventBridge API destination, its API key the secret the hopper made (header
// `x-hopper-token`). An alarm is a pending Signal, once; an alarm back to OK is skipped; a wrong token is refused.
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

const alarm = {
  version: '0', id: 'evt-1', 'detail-type': 'CloudWatch Alarm State Change', source: 'aws.cloudwatch', account: '123456789012', region: 'eu-west-1',
  detail: { alarmName: 'Queue depth', state: { value: 'ALARM', reason: 'Threshold Crossed' }, configuration: { description: 'Orders queue is backing up' } },
};

const deliver = (a: TestApp, payload: unknown, token: string | undefined) => rawRequest(a.url, {
  method: 'POST', path: '/signals/webhook/cw', body: JSON.stringify(payload),
  headers: { 'content-type': 'application/json', ...(token === undefined ? {} : { 'x-hopper-token': token }) },
});

describe('token formats of a signed webhook (issue #3164 part 9)', () => {
  it('the hopper makes the token; an alarm is a pending Signal, once; OK is skipped; a wrong token is refused', async () => {
    const db = tempDbPath();
    cleanup = db.cleanup;
    const jobSources = [{ name: 'cw', plugin: 'signed-webhook', options: { executor: 'test', pollSeconds: 3600, format: 'cloudwatch' } }];
    t = await startTestApp({ dbPath: db.dbPath, plugins: { machines: lanes(1), jobSources }, seams: { waitingRoom: 'wait' } });
    const a = t, token = await a.login();

    const view = (await a.api<{ webhooks: { source: string; format: string; header: string; secretFrom: string }[] }>('GET', '/api/waiting-room/signal-webhooks')).body.webhooks;
    expect(view).toEqual([expect.objectContaining({ source: 'cw', format: 'cloudwatch', header: 'x-hopper-token', secretFrom: 'hopper' })]);
    expect((await a.ui('/ui/api/waiting-room/signal-webhooks', { source: 'cw', action: 'set', value: 'a-value-of-my-own-0123' }, { token })).status).toBe(400);
    const made = await a.ui<{ generatedSecret: string }>('/ui/api/waiting-room/signal-webhooks', { source: 'cw', action: 'make' }, { token });
    expect(made.status).toBe(200);
    const secret = made.body.generatedSecret;

    expect((await deliver(a, alarm, undefined)).status).toBe(401);
    expect((await deliver(a, alarm, `${secret}x`)).status).toBe(401);
    expect((await deliver(a, alarm, secret)).status).toBe(202);
    expect((await deliver(a, alarm, secret)).status).toBe(200);
    const ok = await deliver(a, { ...alarm, id: 'evt-2', detail: { ...alarm.detail, state: { value: 'OK' } } }, secret);
    expect(ok.status).toBe(200);
    expect(JSON.parse(ok.text)).toMatchObject({ skipped: expect.stringContaining('OK') });

    const kept = (await a.api<{ signals: IntakeSignal[] }>('GET', '/api/waiting-room/signals')).body.signals;
    expect(kept).toHaveLength(1);
    expect(kept[0]).toMatchObject({
      key: 'signed-webhook:cw:alarm-evt-1', source: 'cw', summary: 'CloudWatch alarm Queue depth: Orders queue is backing up', trust: 'pending',
      links: [{ kind: 'incident', ref: 'cloudwatch:123456789012:eu-west-1:queue depth' }],
    });
  });
});
