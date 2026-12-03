// Issue #3164 part 3: what a signed webhook delivery says, its Signal, its request card and the item an approved one is.
import { createHmac } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { signalDelivery, signalSignatureHolds, signalWebhookKey, webhookItem, webhookOutcome, webhookRequest, webhookSignal, WEBHOOK_LINE } from '../../src/domain/signal-webhook.ts';
import type { IntakeSignal } from '../../src/domain/signals.ts';

const room = { waitLabels: ['hopper:wait'], hotLabels: ['hopper:hot'] };
const delivery = signalDelivery.parse({ id: 'a-1', title: 'Errors up', body: 'Look at checkout.', url: 'https://github.com/Octo/Shop/pull/9', links: [{ kind: 'thread', ref: 'C1/T2' }], labels: ['hopper:wait'] });
const kept = (s = webhookSignal('alerts', delivery, room)): IntakeSignal => ({ ...s, id: 'sig_1', receivedAt: '2026-12-03T00:00:00.000Z', jobIds: [] });

describe('a signed webhook delivery (issue #3164 part 3)', () => {
  it('checks the signature of the body as sent', () => {
    const body = Buffer.from('{"id":"a"}');
    const sig = `sha256=${createHmac('sha256', 's3cret').update(body).digest('hex')}`;
    expect(signalSignatureHolds('s3cret', body, sig)).toBe(true);
    expect(signalSignatureHolds('other', body, sig)).toBe(false);
    expect(signalSignatureHolds('s3cret', Buffer.from('{"id":"b"}'), sig)).toBe(false);
    expect(signalSignatureHolds('s3cret', body, undefined)).toBe(false);
    expect(signalSignatureHolds('s3cret', body, sig.slice(7))).toBe(false);
  });

  it('refuses a body with no id or title, a spaced id, or an unknown link kind', () => {
    expect(signalDelivery.safeParse({ title: 'x' }).success).toBe(false);
    expect(signalDelivery.safeParse({ id: 'a b', title: 'x' }).success).toBe(false);
    expect(signalDelivery.safeParse({ id: 'a', title: 'x', links: [{ kind: 'nope', ref: 'y' }] }).success).toBe(false);
    expect(signalDelivery.safeParse({ id: 'a', title: 'x', url: 'ftp://x/y' }).success).toBe(false);
  });

  it('makes a pending Signal keyed by its source and id, with its links, labels and text', () => {
    expect(webhookSignal('alerts', delivery, room)).toEqual({
      key: signalWebhookKey('alerts', 'a-1'), sourceType: 'signed-webhook', source: 'alerts', summary: 'Errors up', url: 'https://github.com/Octo/Shop/pull/9',
      links: [{ kind: 'repo', ref: 'octo/shop' }, { kind: 'pull-request', ref: 'octo/shop#9' }, { kind: 'thread', ref: 'c1/t2' }],
      payload: { labels: ['hopper:wait'], text: 'Look at checkout.' }, provenance: { author: 'signed-webhook:alerts' },
      trust: 'pending', priority: 50, hot: false, wait: true,
    });
  });

  it('is a request card while pending, declined once declined, and taken once approved', () => {
    const s = kept();
    expect(webhookOutcome(s)).toMatchObject({ key: s.key, action: 'approve', group: 'request', request: webhookRequest(s) });
    expect(webhookRequest(s)).toMatchObject({ title: 'Errors up', body: 'Look at checkout.', actors: [] });
    expect(webhookOutcome({ ...s, trust: 'declined' })).toMatchObject({ group: 'declined' });
    expect(webhookOutcome({ ...s, trust: 'approved' })).toEqual({ key: s.key, title: 'Errors up' });
  });

  it('an approved Signal is an item of the approved text, of approved origin, told its text is data', () => {
    const item = webhookItem({ ...kept(), trust: 'approved' }, { title: 'Errors up', body: 'Look at checkout.' }, { executor: 'test' });
    expect(item).toMatchObject({ key: signalWebhookKey('alerts', 'a-1'), title: 'Errors up', body: 'Look at checkout.', origin: 'approved', executor: 'test', labels: ['hopper:wait'], env: { HOPPER_SIGNAL: 'sig_1' } });
    expect(item.prompt.startsWith(WEBHOOK_LINE)).toBe(true);
    expect(item.prompt).toContain('links: repo:octo/shop, pull-request:octo/shop#9, thread:c1/t2');
  });
});
