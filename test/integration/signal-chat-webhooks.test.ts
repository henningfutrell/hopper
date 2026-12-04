// Issue #3164 part 10: chat formats through the real daemon. A `signed-webhook` job source with `format: slack` takes
// Slack's Events API: its URL check is answered with the challenge, a mention of the app is a pending Signal of its
// thread, once (Slack's retry is the kept one), and a stale or wrong signature is refused. One with `format: teams` takes
// a Teams outgoing webhook and answers with a message Teams shows in the channel.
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

const SLACK_SECRET = 'slack-signing-secret-0123456789';
const TEAMS_SECRET = Buffer.from('a-teams-security-token-0123456789').toString('base64');

const slack = (a: TestApp, payload: unknown, o: { secret?: string; at?: number } = {}) => {
  const body = JSON.stringify(payload), at = String(o.at ?? Math.floor(Date.now() / 1000));
  const sig = `v0=${createHmac('sha256', o.secret ?? SLACK_SECRET).update(`v0:${at}:${body}`).digest('hex')}`;
  return rawRequest(a.url, { method: 'POST', path: '/signals/webhook/chat', body, headers: { 'content-type': 'application/json', 'x-slack-request-timestamp': at, 'x-slack-signature': sig } });
};
const teams = (a: TestApp, payload: unknown) => {
  const body = JSON.stringify(payload), sig = `HMAC ${createHmac('sha256', Buffer.from(TEAMS_SECRET, 'base64')).update(body).digest('base64')}`;
  return rawRequest(a.url, { method: 'POST', path: '/signals/webhook/channel', body, headers: { 'content-type': 'application/json', authorization: sig } });
};

const mention = {
  type: 'event_callback', team_id: 'T0001', event_id: 'Ev0001',
  event: { type: 'app_mention', user: 'U0001', channel: 'C0001', ts: '1765000000.000100', text: '<@U0BOT> the queue is stuck, see <https://github.com/acme/shop/pull/12>' },
};
const activity = {
  type: 'message', id: '1765000000123', from: { id: '29:abc', name: 'Someone' }, conversation: { id: '19:chan@thread.tacv2;messageid=1765000000100' },
  text: '<at>Hopper</at> the deploy is stuck',
};

describe('chat formats of a signed webhook (issue #3164 part 10)', () => {
  it('Slack: answers the URL check; a mention is a pending Signal of its thread, once; a stale or wrong signature is refused', async () => {
    const db = tempDbPath();
    cleanup = db.cleanup;
    const opts = { executor: 'test', pollSeconds: 3600 };
    const jobSources = [{ name: 'chat', plugin: 'signed-webhook', options: { ...opts, format: 'slack' } }, { name: 'channel', plugin: 'signed-webhook', options: { ...opts, format: 'teams' } }];
    t = await startTestApp({ dbPath: db.dbPath, plugins: { machines: lanes(1), jobSources }, seams: { waitingRoom: 'wait' } });
    const a = t, token = await a.login();

    const view = (await a.api<{ webhooks: { source: string; format: string; header: string; secretFrom: string }[] }>('GET', '/api/waiting-room/signal-webhooks')).body.webhooks;
    expect(view).toEqual(expect.arrayContaining([
      expect.objectContaining({ source: 'chat', format: 'slack', header: 'x-slack-signature', secretFrom: 'provider' }),
      expect.objectContaining({ source: 'channel', format: 'teams', header: 'authorization', secretFrom: 'provider' }),
    ]));
    expect((await a.ui('/ui/api/waiting-room/signal-webhooks', { source: 'chat', action: 'set', value: SLACK_SECRET }, { token })).status).toBe(200);
    expect((await a.ui('/ui/api/waiting-room/signal-webhooks', { source: 'channel', action: 'set', value: TEAMS_SECRET }, { token })).status).toBe(200);

    const check = await slack(a, { type: 'url_verification', challenge: 'abc123', token: 'x' });
    expect(check.status).toBe(200);
    expect(JSON.parse(check.text)).toEqual({ challenge: 'abc123' });

    expect((await slack(a, mention, { secret: 'not-the-secret' })).status).toBe(401);
    expect((await slack(a, mention, { at: Math.floor(Date.now() / 1000) - 600 })).status).toBe(401);
    expect((await slack(a, mention)).status).toBe(202);
    expect((await slack(a, mention)).status).toBe(200);

    const said = await teams(a, activity);
    expect(said.status).toBe(200);
    expect(JSON.parse(said.text)).toMatchObject({ type: 'message', text: expect.any(String) });

    const kept = (await a.api<{ signals: IntakeSignal[] }>('GET', '/api/waiting-room/signals')).body.signals;
    expect(kept).toHaveLength(2);
    expect(kept).toEqual(expect.arrayContaining([
      expect.objectContaining({
        key: 'signed-webhook:chat:event-Ev0001', source: 'chat', trust: 'pending',
        links: expect.arrayContaining([{ kind: 'thread', ref: 'slack:t0001/c0001/1765000000.000100' }, { kind: 'pull-request', ref: 'acme/shop#12' }]),
      }),
      expect.objectContaining({ key: 'signed-webhook:channel:message-1765000000123', source: 'channel', trust: 'pending', summary: 'Teams: the deploy is stuck' }),
    ]));
  });
});
