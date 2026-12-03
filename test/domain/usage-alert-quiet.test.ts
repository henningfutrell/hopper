// Quiet hours of a usage alert rule (issue #3023, part 8): the hours of a day, in a time zone, in which an alert the rule
// raises is still kept, listed and sent to webhooks, but marked quiet, so the outbound channels do not send it. A window
// can pass midnight. Pure.
import { describe, expect, it } from 'vitest';
import { DEFAULT_USAGE_ALERTS, planAlerts, usageAlertRulesProblem, type UsageAlert, type UsageAlertFacts, type UsageAlertRule } from '../../src/domain/usage-alerts.ts';
import { inQuietHours, quietEnded, quietHoursProblem } from '../../src/domain/usage-alert-quiet.ts';

const night = { from: '22:00', to: '07:00', timeZone: 'UTC' };

describe('the quiet hours of a usage alert rule', () => {
  it('holds a time inside the window, also past midnight, and not the end', () => {
    expect(inQuietHours(night, '2026-12-02T23:30:00.000Z')).toBe(true);
    expect(inQuietHours(night, '2026-12-02T03:00:00.000Z')).toBe(true);
    expect(inQuietHours(night, '2026-12-02T22:00:00.000Z')).toBe(true);
    expect(inQuietHours(night, '2026-12-02T07:00:00.000Z')).toBe(false);
    expect(inQuietHours(night, '2026-12-02T12:00:00.000Z')).toBe(false);
  });

  it('holds a window inside one day', () => {
    const lunch = { from: '12:00', to: '13:30', timeZone: 'UTC' };
    expect(inQuietHours(lunch, '2026-12-02T13:29:00.000Z')).toBe(true);
    expect(inQuietHours(lunch, '2026-12-02T13:30:00.000Z')).toBe(false);
    expect(inQuietHours(lunch, '2026-12-02T11:59:00.000Z')).toBe(false);
  });

  it('reads the hour in the time zone of the window', () => {
    const berlin = { ...night, timeZone: 'Europe/Berlin' };
    // 21:30 UTC is 22:30 in Berlin in December.
    expect(inQuietHours(berlin, '2026-12-02T21:30:00.000Z')).toBe(true);
    expect(inQuietHours(berlin, '2026-12-02T06:30:00.000Z')).toBe(false);
  });

  it('refuses a bad time, the same from and to, or a time zone that is not known', () => {
    expect(quietHoursProblem(night)).toBeUndefined();
    expect(quietHoursProblem({ ...night, from: '24:00' })).toMatch(/HH:MM/);
    expect(quietHoursProblem({ ...night, to: '7:00' })).toMatch(/HH:MM/);
    expect(quietHoursProblem({ ...night, to: '22:00' })).toMatch(/differ/);
    expect(quietHoursProblem({ ...night, timeZone: 'Mars/Olympus' })).toMatch(/time zone/);
  });

  it('a rule set with a bad window is refused', () => {
    const rule = { ...DEFAULT_USAGE_ALERTS.rules[0]!, quietHours: { ...night, timeZone: 'Nowhere/Here' } } as UsageAlertRule;
    expect(usageAlertRulesProblem({ rules: [rule] })).toMatch(/budget.*time zone/);
    expect(usageAlertRulesProblem({ rules: [{ ...rule, quietHours: night }] })).toBeUndefined();
  });
});

describe('an alert raised in quiet hours', () => {
  const crossing: UsageAlertFacts = {
    rule: 'runaway-calls', kind: 'runaway', severity: 'warning', subject: 'job:j1', jobId: 'j1', period: '', threshold: 200, used: 250, cap: 200,
    unit: 'calls', base: 'runaway-calls|calls|job:j1', key: 'runaway-calls|calls|job:j1||200', text: 'The job made 250 model calls in 10 minutes.',
  };
  const gate = (now: string) => ({ now, lastClearedAt: () => undefined, raisedToday: 0 });
  const rule = DEFAULT_USAGE_ALERTS.rules[1]!;

  it('is raised, and marked quiet', () => {
    const plan = planAlerts({ ...rule, quietHours: night }, { bases: [crossing.base], crossings: [crossing] }, [], gate('2026-12-02T23:00:00.000Z'));
    expect(plan.raise).toEqual([{ ...crossing, quiet: true }]);
  });

  it('is not marked outside the quiet hours, nor for a rule with none', () => {
    expect(planAlerts({ ...rule, quietHours: night }, { bases: [crossing.base], crossings: [crossing] }, [], gate('2026-12-02T12:00:00.000Z')).raise).toEqual([crossing]);
    expect(planAlerts(rule, { bases: [crossing.base], crossings: [crossing] }, [], gate('2026-12-02T23:00:00.000Z')).raise).toEqual([crossing]);
  });
});

describe('a quiet alert when its quiet hours end (part 13)', () => {
  const rule = { ...DEFAULT_USAGE_ALERTS.rules[1]!, quietHours: night };
  const alert: UsageAlert = {
    id: 'a1', rule: rule.id, kind: 'runaway', severity: 'warning', subject: 'job:j1', jobId: 'j1', period: '', threshold: 200, used: 250, cap: 200,
    unit: 'calls', base: 'b', key: 'k', text: 'The job made 250 model calls in 10 minutes.', quiet: true, raisedAt: '2026-12-02T23:00:00.000Z',
  };
  const day = '2026-12-03T08:00:00.000Z';

  it('is sent once the rule is out of its quiet hours', () => {
    expect(quietEnded([rule], [alert], '2026-12-03T03:00:00.000Z')).toEqual([]);
    expect(quietEnded([rule], [alert], day)).toEqual([alert]);
    expect(quietEnded([{ ...rule, quietHours: undefined }], [alert], '2026-12-03T03:00:00.000Z')).toEqual([alert]);
  });

  it('is not sent twice, nor when cleared, acknowledged or snoozed, nor for a rule off or gone, nor when not quiet', () => {
    expect(quietEnded([rule], [{ ...alert, quietEndedAt: day }], day)).toEqual([]);
    expect(quietEnded([rule], [{ ...alert, clearedAt: day, cleared: 'under' }], day)).toEqual([]);
    expect(quietEnded([rule], [{ ...alert, acknowledgedAt: day, acknowledgedBy: 'Pat' }], day)).toEqual([]);
    expect(quietEnded([rule], [{ ...alert, snoozedUntil: '2026-12-03T07:00:00.000Z' }], day)).toEqual([]);
    expect(quietEnded([{ ...rule, on: false }], [alert], day)).toEqual([]);
    expect(quietEnded([], [alert], day)).toEqual([]);
    const { quiet: _q, ...loud } = alert;
    expect(quietEnded([rule], [loud], day)).toEqual([]);
  });
});
