// Issue #3164 part 11: the meeting formats of a signed webhook. `zoom` takes a Zoom app's meeting summary (AI Companion,
// `meeting.summary_completed`), signed `v0:<timestamp>:<body>` with the app's secret token, and answers Zoom's URL check
// with the token's HMAC. `transcript` takes any notes tool's transcript or notes in the hopper's own signed JSON. Each is
// a Signal of its meeting (a `thread` link), with the links of the URLs its text holds; no person's name or address is kept.
import { createHmac } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { signalFormat, SIGNAL_FORMATS } from '../../src/domain/signal-formats.ts';

const buf = (s: string) => Buffer.from(s);
const now = new Date('2026-12-04T12:00:00Z');
const ts = String(Math.floor(now.getTime() / 1000));
const zoomSig = (secret: string, at: string, body: string) => `v0=${createHmac('sha256', secret).update(`v0:${at}:${body}`).digest('hex')}`;

const summary = {
  event: 'meeting.summary_completed', event_ts: 1765000000000,
  payload: {
    account_id: 'acct-1',
    object: {
      meeting_host_id: 'host-1', meeting_host_email: 'host@example.com', meeting_uuid: 'aDYlohsHRtCd4ii1uC2+hA==', meeting_id: 81234567890,
      meeting_topic: 'Checkout incident review', meeting_start_time: '2026-12-04T10:00:00Z', summary_title: 'Checkout incident review',
      summary_overview: 'The team looked at the checkout failures.',
      summary_details: [{ label: 'Cause', summary: 'A config change, see https://github.com/acme/shop/pull/12' }],
      next_steps: ['Revert the config change', 'Add a check, tracked in https://github.com/acme/shop/issues/7'],
    },
  },
};

const notes = {
  id: 'standup-2026-12-04', title: 'Platform standup', meeting: 'standup-2026-12-04', url: 'https://notes.example.com/m/42',
  summary: 'The deploy queue is stuck.', actionItems: ['Look at https://github.com/acme/shop/pull/12'],
  transcript: [{ speaker: 'Someone', text: 'The queue has been stuck since the morning.' }, { speaker: 'Another', text: 'I will look.' }],
  labels: ['platform'],
};

describe('meeting signal formats (issue #3164 part 11)', () => {
  it('names zoom and transcript: Zoom makes its secret, the hopper makes the transcript one', () => {
    expect(SIGNAL_FORMATS).toEqual(expect.arrayContaining(['zoom', 'transcript']));
    expect(signalFormat('zoom')).toMatchObject({ header: 'x-zm-signature', secretFrom: 'provider' });
    expect(signalFormat('transcript')).toMatchObject({ header: 'x-hopper-signature-256', secretFrom: 'hopper' });
  });

  it('holds a Zoom signature of v0:<timestamp>:<body> only within five minutes of now', () => {
    const f = signalFormat('zoom'), body = JSON.stringify(summary);
    const at = (t: string) => ({ headers: { 'x-zm-request-timestamp': t }, now });
    expect(f.signed('tok3n', buf(body), zoomSig('tok3n', ts, body), at(ts))).toBe(true);
    expect(f.signed('tok3n', buf(body), zoomSig('other', ts, body), at(ts))).toBe(false);
    const old = String(Number(ts) - 301);
    expect(f.signed('tok3n', buf(body), zoomSig('tok3n', old, body), at(old))).toBe(false);
    expect(f.signed('tok3n', buf(body), zoomSig('tok3n', ts, body), { headers: {}, now })).toBe(false);
    expect(f.signed('tok3n', buf(body), undefined, at(ts))).toBe(false);
  });

  it('answers Zoom\'s URL check with the plain token and its HMAC under the secret token', () => {
    const r = signalFormat('zoom').read({ event: 'endpoint.url_validation', payload: { plainToken: 'qgg8vlvZRS6UYooatFL8Aw' } }, {}, 'tok3n');
    expect(r).toEqual({ answer: { plainToken: 'qgg8vlvZRS6UYooatFL8Aw', encryptedToken: createHmac('sha256', 'tok3n').update('qgg8vlvZRS6UYooatFL8Aw').digest('hex') } });
  });

  it('reads a meeting summary into a Signal of its meeting, with its next steps and the links of its text', () => {
    const r = signalFormat('zoom').read(summary, {}, 'tok3n');
    expect(r).toMatchObject({
      delivery: {
        id: 'summary-aDYlohsHRtCd4ii1uC2+hA==', title: 'Zoom meeting: Checkout incident review',
        links: [
          { kind: 'thread', ref: 'zoom:adylohshrtcd4ii1uc2+ha==' },
          { kind: 'repo', ref: 'acme/shop' }, { kind: 'pull-request', ref: 'acme/shop#12' }, { kind: 'issue', ref: 'acme/shop#7' },
        ],
        labels: ['zoom', 'meeting'],
      },
    });
    const text = 'delivery' in r ? r.delivery.body : '';
    expect(text).toContain('Revert the config change');
    expect(text).toContain('Cause: A config change');
    expect(text).not.toContain('host@example.com');
    expect(text).not.toContain('host-1');
  });

  it('skips other Zoom events, and refuses a summary with no meeting', () => {
    const f = signalFormat('zoom');
    expect(f.read({ event: 'recording.transcript_completed', payload: { object: { uuid: 'x' } } }, {}, 'tok3n')).toMatchObject({ skip: expect.any(String) });
    expect(f.read({ event: 'meeting.started', payload: {} }, {}, 'tok3n')).toMatchObject({ skip: expect.any(String) });
    expect(f.read({ event: 'meeting.summary_completed', payload: { object: {} } }, {}, 'tok3n')).toMatchObject({ error: expect.any(String) });
    expect(f.acknowledge?.({ replayed: false })).toEqual({});
  });

  it('holds the transcript format\'s signature as the hopper\'s own', () => {
    const f = signalFormat('transcript'), body = JSON.stringify(notes);
    const sig = `sha256=${createHmac('sha256', 's3cret').update(body).digest('hex')}`;
    expect(f.signed('s3cret', buf(body), sig)).toBe(true);
    expect(f.signed('other', buf(body), sig)).toBe(false);
  });

  it('reads meeting notes into a Signal of the meeting: summary, action items, the transcript without its speakers', () => {
    const r = signalFormat('transcript').read(notes, {});
    expect(r).toMatchObject({
      delivery: {
        id: 'standup-2026-12-04', title: 'Meeting: Platform standup', url: 'https://notes.example.com/m/42',
        links: [{ kind: 'thread', ref: 'meeting:standup-2026-12-04' }, { kind: 'repo', ref: 'acme/shop' }, { kind: 'pull-request', ref: 'acme/shop#12' }],
        labels: ['meeting', 'platform'],
      },
    });
    const text = 'delivery' in r ? r.delivery.body : '';
    expect(text).toContain('- Look at https://github.com/acme/shop/pull/12');
    expect(text).toContain('The queue has been stuck since the morning.');
    expect(text).not.toContain('Someone');
    expect(signalFormat('transcript').read({ ...notes, transcript: 'one plain text transcript' }, {})).toMatchObject({ delivery: { body: expect.stringContaining('one plain text transcript') } });
    expect(signalFormat('transcript').read({ title: 'no id' }, {})).toMatchObject({ error: expect.any(String) });
    expect(signalFormat('transcript').read({ id: 'x', title: 'nothing in it' }, {})).toMatchObject({ error: expect.any(String) });
  });
});
