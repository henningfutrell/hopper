// Issue #3164 part 10: the chat formats of a signed webhook. Slack's Events API signs `v0:<timestamp>:<body>` with the
// app's signing secret and asks the hopper to answer its URL check; a mention of the app, or a direct message to it, is a
// Signal with its thread as a link. Teams' outgoing webhook signs the body with its security token (base64) and shows
// the hopper's answer in the channel. Links in a message's text (a pull request, an issue) become the Signal's links, so
// a chat thread about a pull request groups with that pull request's Signals.
import { createHmac } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { signalFormat, SIGNAL_FORMATS } from '../../src/domain/signal-formats.ts';

const buf = (s: string) => Buffer.from(s);
const now = new Date('2026-12-04T12:00:00Z');
const ts = String(Math.floor(now.getTime() / 1000));
const slackSig = (secret: string, at: string, body: string) => `v0=${createHmac('sha256', secret).update(`v0:${at}:${body}`).digest('hex')}`;

const mention = {
  token: 'unused', team_id: 'T0001', api_app_id: 'A0001', type: 'event_callback', event_id: 'Ev0001', event_time: 1765000000,
  event: {
    type: 'app_mention', user: 'U0001', channel: 'C0001', ts: '1765000000.000200', thread_ts: '1765000000.000100',
    text: '<@U0BOT> checkout fails, see <https://github.com/acme/shop/pull/12|PR 12> &amp; <https://github.com/acme/shop/issues/7>',
  },
};

const teamsSecret = Buffer.from('a-teams-security-token-0123456789').toString('base64');
const teamsSig = (body: string) => `HMAC ${createHmac('sha256', Buffer.from(teamsSecret, 'base64')).update(body).digest('base64')}`;
const activity = {
  type: 'message', id: '1765000000123', timestamp: '2026-12-04T11:59:58Z', serviceUrl: 'https://smba.trafficmanager.net/emea/',
  from: { id: '29:abc', name: 'Someone' }, conversation: { id: '19:chan@thread.tacv2;messageid=1765000000100', conversationType: 'channel' },
  channelData: { teamsTeamId: '19:team@thread.tacv2', channel: { id: '19:chan@thread.tacv2' }, tenant: { id: 'tenant-1' } },
  text: '<at>Hopper</at> the deploy is stuck, see <a href="https://github.com/acme/shop/pull/12">PR 12</a>&nbsp;now',
};

describe('chat signal formats (issue #3164 part 10)', () => {
  it('names slack and teams; each provider makes its secret', () => {
    expect(SIGNAL_FORMATS).toEqual(['hopper', 'sentry', 'pagerduty', 'cloudwatch', 'dynatrace', 'slack', 'teams']);
    expect(signalFormat('slack')).toMatchObject({ header: 'x-slack-signature', secretFrom: 'provider' });
    expect(signalFormat('teams')).toMatchObject({ header: 'authorization', secretFrom: 'provider' });
  });

  it('holds a Slack signature of v0:<timestamp>:<body> only within five minutes of now', () => {
    const f = signalFormat('slack'), body = JSON.stringify(mention);
    const at = (t: string) => ({ headers: { 'x-slack-request-timestamp': t }, now });
    expect(f.signed('s3cret', buf(body), slackSig('s3cret', ts, body), at(ts))).toBe(true);
    expect(f.signed('s3cret', buf(body), slackSig('other', ts, body), at(ts))).toBe(false);
    expect(f.signed('s3cret', buf(`${body} `), slackSig('s3cret', ts, body), at(ts))).toBe(false);
    const old = String(Number(ts) - 301);
    expect(f.signed('s3cret', buf(body), slackSig('s3cret', old, body), at(old))).toBe(false);
    expect(f.signed('s3cret', buf(body), slackSig('s3cret', ts, body), { headers: {}, now })).toBe(false);
    expect(f.signed('s3cret', buf(body), undefined, at(ts))).toBe(false);
  });

  it('answers Slack\'s URL check with its challenge, and keeps nothing', () => {
    expect(signalFormat('slack').read({ type: 'url_verification', challenge: 'abc123', token: 'x' }, {})).toEqual({ answer: { challenge: 'abc123' } });
  });

  it('reads a mention of the app into a Signal of its thread, with the links of its text', () => {
    const r = signalFormat('slack').read(mention, {});
    expect(r).toMatchObject({
      delivery: {
        id: 'event-Ev0001', title: 'Slack: checkout fails, see PR 12 & https://github.com/acme/shop/issues/7',
        links: [
          { kind: 'thread', ref: 'slack:t0001/c0001/1765000000.000100' },
          { kind: 'repo', ref: 'acme/shop' }, { kind: 'pull-request', ref: 'acme/shop#12' }, { kind: 'issue', ref: 'acme/shop#7' },
        ],
        labels: ['slack', 'channel:c0001'],
      },
    });
    const text = 'delivery' in r ? r.delivery.body : '';
    expect(text).toContain('https://github.com/acme/shop/pull/12');
    expect(text).not.toContain('U0001');
  });

  it('reads a direct message to the app; skips a message in a channel, a bot\'s message, an edit and other events', () => {
    const f = signalFormat('slack'), dm = { ...mention, event: { type: 'message', channel_type: 'im', channel: 'D0001', user: 'U0001', ts: '1765000001.000100', text: 'look at the queue' } };
    expect(f.read(dm, {})).toMatchObject({ delivery: { id: 'event-Ev0001', links: [{ kind: 'thread', ref: 'slack:t0001/d0001/1765000001.000100' }] } });
    expect(f.read({ ...dm, event: { ...dm.event, channel_type: 'channel' } }, {})).toMatchObject({ skip: expect.any(String) });
    expect(f.read({ ...dm, event: { ...dm.event, bot_id: 'B1' } }, {})).toMatchObject({ skip: expect.any(String) });
    expect(f.read({ ...dm, event: { ...dm.event, subtype: 'message_changed' } }, {})).toMatchObject({ skip: expect.any(String) });
    expect(f.read({ type: 'app_rate_limited', team_id: 'T0001' }, {})).toMatchObject({ skip: expect.any(String) });
    expect(f.read({ ...mention, event_id: undefined }, {})).toMatchObject({ error: expect.any(String) });
  });

  it('holds a Teams signature: HMAC <base64>, under the base64 security token', () => {
    const f = signalFormat('teams'), body = JSON.stringify(activity);
    expect(f.signed(teamsSecret, buf(body), teamsSig(body))).toBe(true);
    expect(f.signed(teamsSecret, buf(`${body} `), teamsSig(body))).toBe(false);
    expect(f.signed(teamsSecret, buf(body), teamsSig(body).slice('HMAC '.length))).toBe(false);
    expect(f.signed(teamsSecret, buf(body), undefined)).toBe(false);
  });

  it('reads a Teams message into a Signal of its thread, the mention and the markup taken out', () => {
    const r = signalFormat('teams').read(activity, {});
    expect(r).toMatchObject({
      delivery: {
        id: 'message-1765000000123', title: 'Teams: the deploy is stuck, see PR 12 now',
        links: [{ kind: 'thread', ref: 'teams:19:chan@thread.tacv2;messageid=1765000000100' }, { kind: 'repo', ref: 'acme/shop' }, { kind: 'pull-request', ref: 'acme/shop#12' }],
        labels: ['teams'],
      },
    });
    expect('delivery' in r && r.delivery.body).not.toContain('Someone');
    expect(signalFormat('teams').read({ ...activity, type: 'conversationUpdate' }, {})).toMatchObject({ skip: expect.any(String) });
    expect(signalFormat('teams').read({ ...activity, id: undefined }, {})).toMatchObject({ error: expect.any(String) });
  });

  it('answers Teams with a message it shows in the channel', () => {
    const ack = signalFormat('teams').acknowledge;
    expect(ack?.({ replayed: false })).toMatchObject({ type: 'message', text: expect.stringContaining('approves') });
    expect(ack?.({ replayed: true })).toMatchObject({ type: 'message', text: expect.stringContaining('already') });
    expect(signalFormat('slack').acknowledge).toBeUndefined();
  });
});
