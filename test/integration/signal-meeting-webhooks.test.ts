// Issue #3164 part 11: meeting formats through the real daemon. A `signed-webhook` job source with `format: zoom` answers
// Zoom's URL check with the token's HMAC, keeps a meeting summary as a pending Signal of its meeting, once, and answers 200
// as Zoom asks. One with `format: transcript` keeps a notes tool's transcript, signed with the secret the hopper made.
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

const ZOOM_SECRET = 'zoom-secret-token-0123456789';

const zoom = (a: TestApp, payload: unknown, o: { secret?: string } = {}) => {
  const body = JSON.stringify(payload), at = String(Math.floor(Date.now() / 1000));
  const sig = `v0=${createHmac('sha256', o.secret ?? ZOOM_SECRET).update(`v0:${at}:${body}`).digest('hex')}`;
  return rawRequest(a.url, { method: 'POST', path: '/signals/webhook/meetings', body, headers: { 'content-type': 'application/json', 'x-zm-request-timestamp': at, 'x-zm-signature': sig } });
};
const notes = (a: TestApp, payload: unknown, secret: string) => {
  const body = JSON.stringify(payload), sig = `sha256=${createHmac('sha256', secret).update(body).digest('hex')}`;
  return rawRequest(a.url, { method: 'POST', path: '/signals/webhook/notes', body, headers: { 'content-type': 'application/json', 'x-hopper-signature-256': sig } });
};

const summary = {
  event: 'meeting.summary_completed', event_ts: 1765000000000,
  payload: { object: { meeting_uuid: 'uuid-1==', meeting_id: 81234567890, meeting_topic: 'Checkout review', summary_overview: 'See https://github.com/acme/shop/pull/12', next_steps: ['Revert it'] } },
};

describe('meeting formats of a signed webhook (issue #3164 part 11)', () => {
  it('Zoom: answers the URL check; a summary is a pending Signal of its meeting, once; a transcript tool\'s notes too', async () => {
    const db = tempDbPath();
    cleanup = db.cleanup;
    const opts = { executor: 'test', pollSeconds: 3600 };
    const jobSources = [{ name: 'meetings', plugin: 'signed-webhook', options: { ...opts, format: 'zoom' } }, { name: 'notes', plugin: 'signed-webhook', options: { ...opts, format: 'transcript' } }];
    t = await startTestApp({ dbPath: db.dbPath, plugins: { machines: lanes(1), jobSources }, seams: { waitingRoom: 'wait' } });
    const a = t, token = await a.login();

    const view = (await a.api<{ webhooks: { source: string; format: string; header: string; secretFrom: string }[] }>('GET', '/api/waiting-room/signal-webhooks')).body.webhooks;
    expect(view).toEqual(expect.arrayContaining([
      expect.objectContaining({ source: 'meetings', format: 'zoom', header: 'x-zm-signature', secretFrom: 'provider' }),
      expect.objectContaining({ source: 'notes', format: 'transcript', header: 'x-hopper-signature-256', secretFrom: 'hopper' }),
    ]));
    expect((await a.ui('/ui/api/waiting-room/signal-webhooks', { source: 'meetings', action: 'set', value: ZOOM_SECRET }, { token })).status).toBe(200);
    const made = await a.ui<{ generatedSecret: string }>('/ui/api/waiting-room/signal-webhooks', { source: 'notes', action: 'make' }, { token });
    expect(made.status).toBe(200);

    const check = await zoom(a, { event: 'endpoint.url_validation', payload: { plainToken: 'plain-1' } });
    expect(check.status).toBe(200);
    expect(JSON.parse(check.text)).toEqual({ plainToken: 'plain-1', encryptedToken: createHmac('sha256', ZOOM_SECRET).update('plain-1').digest('hex') });

    expect((await zoom(a, summary, { secret: 'not-the-secret' })).status).toBe(401);
    expect((await zoom(a, summary)).status).toBe(200);
    const again = await zoom(a, summary);
    expect(again.status).toBe(200);
    expect(JSON.parse(again.text)).toMatchObject({ key: 'signed-webhook:meetings:summary-uuid-1==' });

    expect((await notes(a, { id: 'standup-1', title: 'Standup', meeting: 'standup-1', summary: 'The queue is stuck.' }, made.body.generatedSecret)).status).toBe(202);

    const kept = (await a.api<{ signals: IntakeSignal[] }>('GET', '/api/waiting-room/signals')).body.signals;
    expect(kept).toHaveLength(2);
    expect(kept).toEqual(expect.arrayContaining([
      expect.objectContaining({
        key: 'signed-webhook:meetings:summary-uuid-1==', source: 'meetings', trust: 'pending', summary: 'Zoom meeting: Checkout review',
        links: expect.arrayContaining([{ kind: 'thread', ref: 'zoom:uuid-1==' }, { kind: 'pull-request', ref: 'acme/shop#12' }]),
      }),
      expect.objectContaining({ key: 'signed-webhook:notes:standup-1', source: 'notes', trust: 'pending', summary: 'Meeting: Standup', links: [{ kind: 'thread', ref: 'meeting:standup-1' }] }),
    ]));
  });
});
