// Issue #3164 part 9: the alert formats that sign with a token, not a body signature. CloudWatch alarms come through an
// EventBridge API destination, Dynatrace problems through its custom webhook integration: each sends the hopper's signing
// secret as is, in the header `x-hopper-token`. The hopper makes that secret; each delivery is read into a Signal's
// delivery, or skipped (an alarm back to OK, a problem resolved).
import { describe, expect, it } from 'vitest';
import { signalFormat, SIGNAL_FORMATS } from '../../src/domain/signal-formats.ts';

const buf = (s: string) => Buffer.from(s);

const alarm = {
  version: '0', id: 'c4c1c1c9-6542-e61b-6ef0-8c4d36933a92', 'detail-type': 'CloudWatch Alarm State Change', source: 'aws.cloudwatch',
  account: '123456789012', time: '2026-12-03T10:00:00Z', region: 'us-east-1',
  resources: ['arn:aws:cloudwatch:us-east-1:123456789012:alarm:Checkout 5xx'],
  detail: {
    alarmName: 'Checkout 5xx',
    state: { value: 'ALARM', reason: 'Threshold Crossed: 1 datapoint [12.0] was greater than the threshold (5.0).', timestamp: '2026-12-03T10:00:00.000+0000' },
    previousState: { value: 'OK' },
    configuration: { description: 'Checkout API answers 5xx', metrics: [{ metricStat: { metric: { namespace: 'AWS/ApplicationELB', name: 'HTTPCode_Target_5XX_Count', dimensions: { LoadBalancer: 'app/checkout/1' } } } }] },
  },
};

const problem = {
  PID: '-4723400349845040212', ProblemID: '1234', State: 'OPEN', ProblemTitle: 'Response time degradation', ProblemSeverity: 'PERFORMANCE',
  ProblemImpact: 'SERVICE', ProblemURL: 'https://abc12345.live.dynatrace.com/#problems/problemdetails;pid=-4723400349845040212',
  ImpactedEntityNames: 'Checkout API, Payments', ProblemDetailsText: 'Response time 2.4 s, above the 1 s baseline.', Tags: 'team:shop',
};

describe('token signal formats (issue #3164 part 9)', () => {
  it('names cloudwatch and dynatrace; the hopper makes their secret; the token rides in x-hopper-token', () => {
    expect(SIGNAL_FORMATS).toEqual(['hopper', 'sentry', 'pagerduty', 'cloudwatch', 'dynatrace']);
    for (const id of ['cloudwatch', 'dynatrace'] as const) {
      const f = signalFormat(id);
      expect(f).toMatchObject({ header: 'x-hopper-token', secretFrom: 'hopper' });
      expect(f.signed('s3cret', buf('{}'), 's3cret')).toBe(true);
      expect(f.signed('s3cret', buf('{}'), ' s3cret ')).toBe(true);
      expect(f.signed('s3cret', buf('{}'), 's3creT')).toBe(false);
      expect(f.signed('s3cret', buf('{}'), '')).toBe(false);
      expect(f.signed('s3cret', buf('{}'), undefined)).toBe(false);
    }
  });

  it('reads a CloudWatch alarm in ALARM, and skips OK, INSUFFICIENT_DATA and other events', () => {
    const r = signalFormat('cloudwatch').read(alarm, {});
    expect(r).toMatchObject({
      delivery: {
        id: 'alarm-c4c1c1c9-6542-e61b-6ef0-8c4d36933a92', title: 'CloudWatch alarm Checkout 5xx: Checkout API answers 5xx',
        url: 'https://us-east-1.console.aws.amazon.com/cloudwatch/home?region=us-east-1#alarmsV2:alarm/Checkout%205xx',
        links: [{ kind: 'incident', ref: 'cloudwatch:123456789012:us-east-1:checkout 5xx' }], labels: ['cloudwatch', 'region:us-east-1', 'namespace:aws/applicationelb'],
      },
    });
    expect('delivery' in r && r.delivery.body).toContain('Threshold Crossed');
    const ok = { ...alarm, detail: { ...alarm.detail, state: { value: 'OK' } } };
    expect(signalFormat('cloudwatch').read(ok, {})).toMatchObject({ skip: expect.stringContaining('OK') });
    expect(signalFormat('cloudwatch').read({ ...ok, detail: { ...ok.detail, state: { value: 'INSUFFICIENT_DATA' } } }, {})).toMatchObject({ skip: expect.any(String) });
    expect(signalFormat('cloudwatch').read({ ...alarm, 'detail-type': 'EC2 Instance State-change Notification', source: 'aws.ec2' }, {})).toMatchObject({ skip: expect.any(String) });
    expect(signalFormat('cloudwatch').read({ ...alarm, id: undefined }, {})).toMatchObject({ error: expect.any(String) });
  });

  it('reads a Dynatrace problem open, once per problem, and skips a resolve', () => {
    const r = signalFormat('dynatrace').read(problem, {});
    expect(r).toMatchObject({
      delivery: {
        id: 'problem--4723400349845040212', title: 'Dynatrace P-1234: Response time degradation', url: problem.ProblemURL,
        links: [{ kind: 'service', ref: 'checkout api' }, { kind: 'service', ref: 'payments' }, { kind: 'incident', ref: 'dynatrace:-4723400349845040212' }],
        labels: ['dynatrace', 'severity:performance', 'impact:service'],
      },
    });
    expect('delivery' in r && r.delivery.body).toContain('2.4 s');
    // An update of the same open problem is the same delivery: a resend is the kept Signal.
    expect(signalFormat('dynatrace').read({ ...problem, ProblemDetailsText: 'Now 3 s.' }, {})).toMatchObject({ delivery: { id: 'problem--4723400349845040212' } });
    expect(signalFormat('dynatrace').read({ ...problem, State: 'RESOLVED' }, {})).toMatchObject({ skip: expect.stringContaining('RESOLVED') });
    expect(signalFormat('dynatrace').read({ State: 'OPEN' }, {})).toMatchObject({ error: expect.stringContaining('PID') });
  });
});
