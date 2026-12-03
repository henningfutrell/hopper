// Usage alerts (issue #3023, part 2): the runaway job rule. A rule looks at one job's usage events in a short window that
// ends at the job's last model call — its tokens, its estimated cost, its model calls or its retries — and raises an alert
// when the window holds the rule's limit or more. Its action is notify (the default), park, or hold (part 11). One cause alerts once, as
// the budget rule's alerts do. Pure.
import { describe, expect, it } from 'vitest';
import { pushTimesOf, repeatsOf, runawayCrossings, runawayHolds, windowUseOf, type RunawayAlertRule, type WindowUse } from '../../src/domain/usage-alert-runaway.ts';
import { DEFAULT_USAGE_ALERTS, planAlerts, usageAlertRulesProblem, type UsageAlert } from '../../src/domain/usage-alerts.ts';
import type { DomainEvent } from '../../src/domain/types.ts';
import type { UsageEvent } from '../../src/domain/usage-events.ts';

const rule: RunawayAlertRule = {
  id: 'runaway-calls', kind: 'runaway', on: true, severity: 'warning', scope: { kind: 'all' }, metric: 'calls', limit: 3, windowMinutes: 10, action: 'notify', cooldownMinutes: 60, dailyCap: 20,
};
const use = (o: Partial<WindowUse> = {}): WindowUse => ({ calls: 0, tokens: 0, costUsd: 0, retries: 0, repeats: 0, noPush: 0, cacheWrites: 0, from: '2026-12-02T09:50:00.000Z', to: '2026-12-02T10:00:00.000Z', ...o });
const job = { id: 'j1', repo: 'owner/a' };

const event = (id: string, at: string, o: Partial<UsageEvent> = {}): UsageEvent => ({
  id, at, jobId: 'j1', session: 's1', harness: 'claude-code', source: 'log', readAt: '2026-12-02T10:05:00.000Z', model: 'claude-opus-5-5',
  input: 10, output: 20, cacheRead: 100, cacheWrite: 0, ...o,
});

describe('the default usage alert rules (issue #3023, part 2)', () => {
  it('add two runaway rules that only notify: model calls and cost in 10 minutes', () => {
    expect(DEFAULT_USAGE_ALERTS.rules.map((r) => r.id)).toEqual(['budget', 'runaway-calls', 'runaway-cost', 'runaway-repeats', 'runaway-no-push', 'spike-tokens', 'spike-cost', 'drift-policy', 'drift-unpriced', 'drift-served', 'prompt-bloat', 'prompt-growth', 'prompt-reasoning', 'prompt-size', 'prompt-new', 'prompt-tier', 'reconcile-cost', 'spike-job-tokens', 'prompt-repeat', 'runaway-cache-writes', 'content-secret', 'content-override', 'content-url']);
    expect(DEFAULT_USAGE_ALERTS.rules.slice(1, 5)).toEqual([
      { id: 'runaway-calls', kind: 'runaway', on: true, severity: 'warning', scope: { kind: 'all' }, metric: 'calls', limit: 200, windowMinutes: 10, action: 'notify', cooldownMinutes: 60, dailyCap: 20 },
      { id: 'runaway-cost', kind: 'runaway', on: true, severity: 'warning', scope: { kind: 'all' }, metric: 'costUsd', limit: 25, windowMinutes: 10, action: 'notify', cooldownMinutes: 60, dailyCap: 20 },
      // Part 20: the same tool call 10 times in 10 minutes.
      { id: 'runaway-repeats', kind: 'runaway', on: true, severity: 'warning', scope: { kind: 'all' }, metric: 'repeats', limit: 10, windowMinutes: 10, action: 'notify', cooldownMinutes: 60, dailyCap: 20 },
      // Part 21: 150 model calls in 60 minutes with no push.
      { id: 'runaway-no-push', kind: 'runaway', on: true, severity: 'info', scope: { kind: 'all' }, metric: 'noPush', limit: 150, windowMinutes: 60, action: 'notify', cooldownMinutes: 60, dailyCap: 20 },
    ]);
  });

  // Part 34: cache-write churn, the tokens written to the cache in the window (the `cache_churn` waste signal's, in a short window).
  it('add a cache-write churn rule that only notifies, before the content rules', () => {
    expect(DEFAULT_USAGE_ALERTS.rules.find((r) => r.id === 'runaway-cache-writes')).toEqual(
      { id: 'runaway-cache-writes', kind: 'runaway', on: true, severity: 'info', scope: { kind: 'all' }, metric: 'cacheWrites', limit: 3_000_000, windowMinutes: 30, action: 'notify', cooldownMinutes: 60, dailyCap: 20 });
    expect(usageAlertRulesProblem({ rules: [{ ...rule, metric: 'cacheWrites', limit: 2.5 }] })).toMatch(/limit/);
    expect(usageAlertRulesProblem({ rules: [{ ...rule, metric: 'cacheWrites', limit: 5_000_000 }] })).toBeUndefined();
  });

  it('refuses a runaway rule with no limit, or a part of a call or retry as its limit', () => {
    expect(usageAlertRulesProblem({ rules: [rule] })).toBeUndefined();
    expect(usageAlertRulesProblem({ rules: [{ ...rule, limit: 0 }] })).toMatch(/limit/);
    expect(usageAlertRulesProblem({ rules: [{ ...rule, limit: 2.5 }] })).toMatch(/limit/);
    expect(usageAlertRulesProblem({ rules: [{ ...rule, metric: 'costUsd', limit: 2.5 }] })).toBeUndefined();
    expect(usageAlertRulesProblem({ rules: [{ ...rule, metric: 'repeats', limit: 2.5 }] })).toMatch(/limit/);
    expect(usageAlertRulesProblem({ rules: [{ ...rule, metric: 'repeats', limit: 501 }] })).toMatch(/at most 500/);
    expect(usageAlertRulesProblem({ rules: [{ ...rule, metric: 'noPush', limit: 2.5 }] })).toMatch(/limit/);
    expect(usageAlertRulesProblem({ rules: [{ ...rule, metric: 'noPush', limit: 501 }] })).toMatch(/at most 500/);
  });
});

describe('a job\'s window of use', () => {
  it('sums the calls in the window that ends at its last call; none with no event', () => {
    const events = [
      event('e1', '2026-12-02T09:40:00.000Z', { input: 1000 }),
      event('e2', '2026-12-02T09:55:00.000Z', { costUsd: 1.5, retries: 2 }),
      event('e3', '2026-12-02T10:00:00.000Z', { costUsd: 0.5 }),
    ];
    expect(windowUseOf(events, 10)).toEqual({ calls: 2, tokens: 260, costUsd: 2, retries: 2, repeats: 0, noPush: 2, cacheWrites: 0, from: '2026-12-02T09:50:00.000Z', to: '2026-12-02T10:00:00.000Z' });
    expect(windowUseOf([], 10)).toBeUndefined();
  });

  it('sums the tokens written to the cache in the window as its cache writes (part 34)', () => {
    const events = [
      event('e1', '2026-12-02T09:40:00.000Z', { cacheWrite: 9000 }),
      event('e2', '2026-12-02T09:55:00.000Z', { cacheWrite: 400 }),
      event('e3', '2026-12-02T10:00:00.000Z', { cacheWrite: 600 }),
    ];
    expect(windowUseOf(events, 10)?.cacheWrites).toBe(1000);
    const crossed = runawayCrossings({ ...rule, metric: 'cacheWrites', limit: 1000 }, { job, use: windowUseOf(events, 10) });
    expect(crossed.crossings).toMatchObject([{ metric: 'cacheWrites', used: 1000, unit: 'tokens', text: 'The job wrote 1,000 tokens to the cache in 10 minutes, at the limit of 1,000 or over it.' }]);
    expect(runawayCrossings({ ...rule, metric: 'cacheWrites', limit: 1001 }, { job, use: windowUseOf(events, 10) }).crossings).toEqual([]);
  });

  it('counts the most calls of the window with one tool hash as its repeats (part 20)', () => {
    const events = [
      event('e1', '2026-12-02T09:40:00.000Z', { toolHash: 'aaaaaaaaaaaaaaaa' }),
      event('e2', '2026-12-02T09:52:00.000Z', { toolHash: 'aaaaaaaaaaaaaaaa' }),
      event('e3', '2026-12-02T09:54:00.000Z', { toolHash: 'bbbbbbbbbbbbbbbb' }),
      event('e4', '2026-12-02T09:56:00.000Z', { toolHash: 'aaaaaaaaaaaaaaaa' }),
      event('e5', '2026-12-02T09:58:00.000Z'),
      event('e6', '2026-12-02T10:00:00.000Z'),
    ];
    // e1 is before the window; the calls with no tool use are no repeats.
    expect(windowUseOf(events, 10)?.repeats).toBe(2);
    expect(repeatsOf(['x', undefined, 'y', 'x', undefined, 'x'])).toBe(3);
    expect(repeatsOf([undefined, undefined])).toBe(0);
  });

  it('counts the calls of the window after the job\'s last push as its calls with no push (part 21)', () => {
    const events = [
      event('e1', '2026-12-02T09:52:00.000Z'),
      event('e2', '2026-12-02T09:54:00.000Z'),
      event('e3', '2026-12-02T09:56:00.000Z'),
      event('e4', '2026-12-02T10:00:00.000Z'),
    ];
    expect(windowUseOf(events, 10)?.noPush).toBe(4);
    expect(windowUseOf(events, 10, '2026-12-02T09:54:00.000Z')?.noPush).toBe(2);
    expect(windowUseOf(events, 10, '2026-12-02T09:40:00.000Z')?.noPush).toBe(4);
    expect(windowUseOf(events, 10, '2026-12-02T10:01:00.000Z')?.noPush).toBe(0);
  });

  it('reads the times of a job\'s git pushes through the hopper from its proxy events, oldest first (part 21)', () => {
    const proxy = (at: string, op: string, type = 'github_proxy.done') => ({ seq: 1, schemaVersion: 1, id: at, type, at, subjects: {}, data: { op } }) as unknown as DomainEvent;
    expect(pushTimesOf([
      proxy('2026-12-02T09:58:00.000Z', 'git.push'),
      proxy('2026-12-02T09:57:00.000Z', 'issue.create'),
      proxy('2026-12-02T09:50:00.000Z', 'git.push', 'gitlab_proxy.done'),
    ])).toEqual(['2026-12-02T09:50:00.000Z', '2026-12-02T09:58:00.000Z']);
    expect(pushTimesOf([])).toEqual([]);
  });

  it('counts an event with no time of its own at the time it was read', () => {
    const { at: _, ...noTime } = event('e1', '');
    expect(windowUseOf([noTime], 5)).toMatchObject({ calls: 1, to: '2026-12-02T10:05:00.000Z' });
  });
});

describe('the runaway crossings', () => {
  it('names the job when its window holds the limit or more, with its numbers and plain words', () => {
    expect(runawayCrossings(rule, { job, use: use({ calls: 2 }) })).toEqual({ bases: ['runaway-calls|calls|job:j1'], crossings: [] });
    const r = runawayCrossings(rule, { job, use: use({ calls: 3 }) });
    expect(r.crossings).toEqual([{
      rule: 'runaway-calls', kind: 'runaway', severity: 'warning', metric: 'calls', windowMinutes: 10, action: 'notify', subject: 'job:j1', jobId: 'j1', repo: 'owner/a',
      period: '', threshold: 3, used: 3, cap: 3, unit: 'calls', base: 'runaway-calls|calls|job:j1', key: 'runaway-calls|calls|job:j1||3',
      text: 'The job made 3 model calls in 10 minutes, at the limit of 3 or over it.',
    }]);
  });

  it('words each metric, and says when its rule parks the job', () => {
    const text = (o: Partial<RunawayAlertRule>, u: Partial<WindowUse>): string | undefined => runawayCrossings({ ...rule, ...o }, { job, use: use(u) }).crossings[0]?.text;
    expect(text({ metric: 'tokens', limit: 1_000_000 }, { tokens: 1_234_567 })).toBe('The job used 1,234,567 tokens in 10 minutes, at the limit of 1,000,000 or over it.');
    expect(text({ metric: 'costUsd', limit: 20 }, { costUsd: 24.567 })).toBe('The job spent $24.57 in 10 minutes, at the limit of $20.00 or over it.');
    expect(text({ metric: 'retries', limit: 5, action: 'park' }, { retries: 7 })).toBe('The job retried model calls 7 times in 10 minutes, at the limit of 5 or over it. Its rule parks it.');
    expect(text({ metric: 'repeats', limit: 10 }, { repeats: 12 })).toBe('The job made the same tool call 12 times in 10 minutes, at the limit of 10 or over it.');
    expect(runawayCrossings({ ...rule, metric: 'repeats', limit: 10 }, { job, use: use({ repeats: 12 }) }).crossings[0]).toMatchObject({ metric: 'repeats', used: 12, unit: 'calls' });
    expect(text({ metric: 'noPush', limit: 150, windowMinutes: 60 }, { noPush: 151 })).toBe('The job made 151 model calls with no push in 60 minutes, at the limit of 150 or over it.');
    expect(runawayCrossings({ ...rule, metric: 'noPush', limit: 150 }, { job, use: use({ noPush: 151 }) }).crossings[0]).toMatchObject({ metric: 'noPush', used: 151, unit: 'calls' });
  });

  it('looks only at a job in its scope; a job with no event in the window crosses nothing', () => {
    expect(runawayCrossings({ ...rule, scope: { kind: 'repo', repo: 'owner/b' } }, { job, use: use({ calls: 99 }) })).toEqual({ bases: [], crossings: [] });
    expect(runawayCrossings(rule, { job, use: undefined })).toEqual({ bases: ['runaway-calls|calls|job:j1'], crossings: [] });
  });

  it('raises once while the window holds it, and clears when the window goes under the limit', () => {
    const now = '2026-12-02T10:00:00.000Z';
    const gate = { now, lastClearedAt: () => undefined, raisedToday: 0 };
    const over = runawayCrossings(rule, { job, use: use({ calls: 5 }) });
    expect(planAlerts(rule, over, [], gate).raise).toHaveLength(1);
    const open: UsageAlert = { id: 'a1', ...over.crossings[0]!, raisedAt: now };
    expect(planAlerts(rule, runawayCrossings(rule, { job, use: use({ calls: 9 }) }), [open], gate)).toEqual({ raise: [], clear: [] });
    expect(planAlerts(rule, runawayCrossings(rule, { job, use: use({ calls: 1 }) }), [open], gate).clear).toEqual([{ alert: open, why: 'under' }]);
  });
});

describe('the hold action (part 11)', () => {
  const hold: RunawayAlertRule = { ...rule, id: 'loop', action: 'hold' };
  const now = '2026-12-02T10:00:00.000Z';
  const alert = (o: Partial<UsageAlert> = {}): UsageAlert => ({ id: 'a1', ...runawayCrossings(hold, { job, use: use({ calls: 5 }) }).crossings[0]!, raisedAt: now, ...o });
  const waiting = [{ id: 'w1', repo: 'owner/a' }, { id: 'w2', repo: 'owner/b' }, { id: 'w3' }];

  it('says that its rule holds new work in the job\'s repository, or in every repository', () => {
    expect(alert().text).toBe('The job made 5 model calls in 10 minutes, at the limit of 3 or over it. Its rule holds new work in owner/a.');
    expect(runawayCrossings(hold, { job: { id: 'j2' }, use: use({ calls: 5 }) }).crossings[0]!.text).toBe('The job made 5 model calls in 10 minutes, at the limit of 3 or over it. Its rule holds new work in every repository.');
  });

  it('holds the waiting jobs of the runaway job\'s repository while its alert is open, with why', () => {
    expect(runawayHolds([hold], [alert()], waiting, now)).toEqual([{
      jobId: 'w1',
      reason: 'Held by the usage alert loop: the job j1 made 5 model calls in 10 minutes, at the limit of 3 or over it. Acknowledge or snooze the alert to let new work start.',
    }]);
  });

  it('holds every waiting job when the runaway job has no repository', () => {
    const { repo: _, ...noRepo } = alert();
    expect(runawayHolds([hold], [noRepo], waiting, now).map((h) => h.jobId)).toEqual(['w1', 'w2', 'w3']);
  });

  it('holds nothing once the alert is acknowledged, while it is snoozed, or when its rule no longer holds', () => {
    expect(runawayHolds([hold], [alert({ acknowledgedAt: now })], waiting, now)).toEqual([]);
    expect(runawayHolds([hold], [alert({ snoozedUntil: '2026-12-02T11:00:00.000Z' })], waiting, now)).toEqual([]);
    expect(runawayHolds([hold], [alert({ snoozedUntil: '2026-12-02T09:00:00.000Z' })], waiting, now)).toHaveLength(1);
    expect(runawayHolds([{ ...hold, action: 'notify' }], [alert()], waiting, now)).toEqual([]);
    expect(runawayHolds([{ ...hold, on: false }], [alert()], waiting, now)).toEqual([]);
    expect(runawayHolds([], [alert()], waiting, now)).toEqual([]);
  });

  it('a rule with the hold action is valid', () => {
    expect(usageAlertRulesProblem({ rules: [hold] })).toBeUndefined();
  });
});
