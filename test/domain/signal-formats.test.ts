// Issue #3164 part 8: alert formats of a signed webhook. Sentry and PagerDuty sign their deliveries with a secret they make,
// in their own header; each delivery they send is read into a Signal's delivery, or skipped (a resolve, a ping).
import { createHmac } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { signalFormat, SIGNAL_FORMATS } from '../../src/domain/signal-formats.ts';

const hex = (secret: string, body: string) => createHmac('sha256', secret).update(body).digest('hex');
const buf = (s: string) => Buffer.from(s);

describe('signal formats (issue #3164 part 8)', () => {
  it('names hopper, sentry and pagerduty; hopper is the default', () => {
    expect(SIGNAL_FORMATS.slice(0, 3)).toEqual(['hopper', 'sentry', 'pagerduty']);
    expect(signalFormat('hopper')).toMatchObject({ header: 'x-hopper-signature-256', secretFrom: 'hopper' });
    expect(signalFormat('sentry')).toMatchObject({ header: 'sentry-hook-signature', secretFrom: 'provider' });
    expect(signalFormat('pagerduty')).toMatchObject({ header: 'x-pagerduty-signature', secretFrom: 'provider' });
  });

  it('checks each provider\'s signature', () => {
    const body = '{"a":1}';
    expect(signalFormat('hopper').signed('s', buf(body), `sha256=${hex('s', body)}`)).toBe(true);
    expect(signalFormat('sentry').signed('s', buf(body), hex('s', body))).toBe(true);
    expect(signalFormat('sentry').signed('s', buf(body), hex('t', body))).toBe(false);
    expect(signalFormat('sentry').signed('s', buf(body), undefined)).toBe(false);
    // PagerDuty sends a list while it rotates its secret: any one holds.
    expect(signalFormat('pagerduty').signed('s', buf(body), `v1=${hex('old', body)},v1=${hex('s', body)}`)).toBe(true);
    expect(signalFormat('pagerduty').signed('s', buf(body), `v1=${hex('old', body)}`)).toBe(false);
    expect(signalFormat('pagerduty').signed('s', buf(body), hex('s', body))).toBe(false);
  });

  it('reads a Sentry issue alert, and skips a resolve and an install', () => {
    const issue = { action: 'created', data: { issue: { id: '4031', shortId: 'SHOP-1F', title: 'TypeError: cart is undefined', culprit: 'cart.ts in total', level: 'error', web_url: 'https://acme.sentry.io/issues/4031/', project: { slug: 'Checkout' } } } };
    const r = signalFormat('sentry').read(issue, { 'sentry-hook-resource': 'issue' });
    expect(r).toMatchObject({
      delivery: {
        id: 'issue-4031-created', title: 'Sentry SHOP-1F: TypeError: cart is undefined', url: 'https://acme.sentry.io/issues/4031/',
        links: [{ kind: 'service', ref: 'checkout' }, { kind: 'incident', ref: 'sentry:4031' }], labels: ['sentry', 'level:error'],
      },
    });
    expect('delivery' in r && r.delivery.body).toContain('cart.ts in total');
    expect(signalFormat('sentry').read({ ...issue, action: 'resolved' }, { 'sentry-hook-resource': 'issue' })).toMatchObject({ skip: expect.stringContaining('resolved') });
    expect(signalFormat('sentry').read({ action: 'created', data: {} }, { 'sentry-hook-resource': 'installation' })).toMatchObject({ skip: expect.any(String) });
  });

  it('reads a Sentry event alert and a metric alert', () => {
    const event = { action: 'triggered', data: { event: { event_id: 'ab12', title: 'Timeout calling payments', issue_id: '77', web_url: 'https://acme.sentry.io/issues/77/events/ab12/', level: 'warning', project: 9 }, triggered_rule: 'Payments timeouts' } };
    expect(signalFormat('sentry').read(event, { 'sentry-hook-resource': 'event_alert' })).toMatchObject({
      delivery: { id: 'event-ab12', title: 'Sentry alert Payments timeouts: Timeout calling payments', links: [{ kind: 'incident', ref: 'sentry:77' }], labels: ['sentry', 'level:warning'] },
    });
    const metric = { action: 'critical', data: { metric_alert: { id: '12', alert_rule: { name: 'p95 latency' } }, description_title: 'Critical: p95 latency above 2 s', description_text: '2.4 s in the last 5 minutes', web_url: 'https://acme.sentry.io/alerts/12/' } };
    expect(signalFormat('sentry').read(metric, { 'sentry-hook-resource': 'metric_alert' })).toMatchObject({
      delivery: { id: 'metric-12-critical', title: 'Sentry metric alert: Critical: p95 latency above 2 s', links: [{ kind: 'incident', ref: 'sentry-metric:12' }], labels: ['sentry', 'level:critical'] },
    });
    expect(signalFormat('sentry').read({ ...metric, action: 'resolved' }, { 'sentry-hook-resource': 'metric_alert' })).toMatchObject({ skip: expect.any(String) });
  });

  it('reads a PagerDuty incident triggered, and skips a resolve and a ping', () => {
    const triggered = { event: { id: '01DEN', event_type: 'incident.triggered', resource_type: 'incident', data: { id: 'PGR0VU2', number: 42, title: 'Checkout is down', html_url: 'https://acme.pagerduty.com/incidents/PGR0VU2', urgency: 'high', service: { id: 'PSVC', summary: 'Checkout API' }, priority: { summary: 'P1' } } } };
    expect(signalFormat('pagerduty').read(triggered, {})).toMatchObject({
      delivery: {
        id: '01DEN', title: 'PagerDuty #42: Checkout is down', url: 'https://acme.pagerduty.com/incidents/PGR0VU2',
        links: [{ kind: 'service', ref: 'checkout api' }, { kind: 'incident', ref: 'pagerduty:pgr0vu2' }], labels: ['pagerduty', 'urgency:high', 'priority:p1'],
      },
    });
    const resolved = { event: { ...triggered.event, id: '01DEO', event_type: 'incident.resolved' } };
    expect(signalFormat('pagerduty').read(resolved, {})).toMatchObject({ skip: expect.stringContaining('incident.resolved') });
    expect(signalFormat('pagerduty').read({ event: { id: 'p', event_type: 'pagey.ping' } }, {})).toMatchObject({ skip: expect.any(String) });
    expect(signalFormat('pagerduty').read({ nope: 1 }, {})).toMatchObject({ error: expect.any(String) });
  });

  it('reads the hopper\'s own format as before', () => {
    expect(signalFormat('hopper').read({ id: 'a', title: 'T' }, {})).toMatchObject({ delivery: { id: 'a', title: 'T', body: '', links: [], labels: [] } });
    expect(signalFormat('hopper').read({ id: 'a' }, {})).toMatchObject({ error: expect.stringContaining('title') });
  });
});
