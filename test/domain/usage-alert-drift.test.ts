// Usage alerts (issue #3023, part 6): the model and price drift rule. A rule looks at the model calls of one job in a
// window that ends at the job's last call, and names each model that drifts: one the routing policy does not allow (a
// guardrail miss), one with no price in the price book, or one that served a call the job asked another model for. One
// alert per model and job; it clears when the window holds no call of that model. Model names only, never a prompt. Pure.
import { describe, expect, it } from 'vitest';
import { driftCrossings, windowCallsOf, type DriftAlertRule, type DriftCall } from '../../src/domain/usage-alert-drift.ts';
import { DEFAULT_USAGE_ALERTS, planAlerts, usageAlertRulesProblem, type UsageAlert } from '../../src/domain/usage-alerts.ts';
import { serves } from '../../src/domain/usage-events.ts';

const rule = (check: DriftAlertRule['check'], o: Partial<DriftAlertRule> = {}): DriftAlertRule => ({
  id: `drift-${check}`, kind: 'drift', on: true, severity: 'warning', scope: { kind: 'all' }, check, windowMinutes: 60, cooldownMinutes: 60, dailyCap: 20, ...o,
});
const job = { id: 'j1', repo: 'owner/a' };
const call = (model: string, o: Partial<DriftCall> = {}): DriftCall => ({ model, at: '2026-12-02T10:00:00.000Z', readAt: '2026-12-02T10:05:00.000Z', ...o });
const everything = { allowed: () => true, priced: () => true };

describe('the default drift rules (issue #3023, part 6)', () => {
  it('add three drift rules that notify: a model the policy does not allow, a model with no price, a served model that differs', () => {
    expect(DEFAULT_USAGE_ALERTS.rules.map((r) => r.id)).toEqual(['budget', 'runaway-calls', 'runaway-cost', 'runaway-repeats', 'runaway-no-push', 'spike-tokens', 'spike-cost', 'drift-policy', 'drift-unpriced', 'drift-served', 'prompt-bloat', 'prompt-growth', 'prompt-reasoning', 'prompt-size', 'prompt-new', 'prompt-tier', 'reconcile-cost', 'spike-job-tokens', 'prompt-repeat', 'runaway-cache-writes', 'content-secret', 'content-override', 'content-url']);
    expect(DEFAULT_USAGE_ALERTS.rules.slice(7, 10)).toEqual([
      { id: 'drift-policy', kind: 'drift', on: true, severity: 'warning', scope: { kind: 'all' }, check: 'policy', windowMinutes: 60, cooldownMinutes: 60, dailyCap: 20 },
      { id: 'drift-unpriced', kind: 'drift', on: true, severity: 'info', scope: { kind: 'all' }, check: 'unpriced', windowMinutes: 60, cooldownMinutes: 60, dailyCap: 20 },
      { id: 'drift-served', kind: 'drift', on: true, severity: 'info', scope: { kind: 'all' }, check: 'served', windowMinutes: 60, cooldownMinutes: 60, dailyCap: 20 },
    ]);
  });

  it('refuses a drift rule whose window is not a whole number of minutes from 1 to 1440', () => {
    expect(usageAlertRulesProblem({ rules: [rule('policy')] })).toBeUndefined();
    expect(usageAlertRulesProblem({ rules: [rule('policy', { windowMinutes: 0 })] })).toMatch(/window/);
    expect(usageAlertRulesProblem({ rules: [rule('policy', { windowMinutes: 1.5 })] })).toMatch(/window/);
    expect(usageAlertRulesProblem({ rules: [rule('policy', { windowMinutes: 1441 })] })).toMatch(/window/);
  });
});

describe('a served model', () => {
  it('serves the model asked for when it names it, also by its alias', () => {
    expect(serves('claude-opus-5-5', 'claude-opus-5-5')).toBe(true);
    expect(serves('claude-opus-5-5-20261101', 'claude-opus-5-5')).toBe(true);
    expect(serves('claude-opus-5-5[1m]', 'claude-opus-5-5')).toBe(true);
    expect(serves('claude-sonnet-5-5', 'sonnet')).toBe(true);
    expect(serves('claude-sonnet-5-5', 'opus')).toBe(false);
    expect(serves('claude-sonnet-5-5', 'claude-opus-5-5')).toBe(false);
  });
});

describe('a job\'s window of calls', () => {
  it('keeps the calls in the window that ends at its last call; a call with no time counts at its read time', () => {
    const calls = [call('a', { at: '2026-12-02T08:59:00.000Z' }), call('b', { at: '2026-12-02T09:30:00.000Z' }), call('c')];
    expect(windowCallsOf(calls, 60).map((c) => c.model)).toEqual(['b', 'c']);
    const { at: _, ...noTime } = call('d');
    expect(windowCallsOf([...calls, noTime], 10).map((c) => c.model)).toEqual(['c', 'd']);
    expect(windowCallsOf([], 10)).toEqual([]);
  });
});

describe('the drift crossings', () => {
  it('names a model the routing policy does not allow, one alert per model, with the count of its calls', () => {
    const allowed = (m: string): boolean => m.startsWith('claude-sonnet');
    const r = driftCrossings(rule('policy'), { job, calls: [call('claude-opus-5-5'), call('claude-opus-5-5'), call('claude-sonnet-5-5')], allowed, priced: () => true });
    expect(r).toEqual({
      bases: ['drift-policy|policy|job:j1'],
      crossings: [{
        rule: 'drift-policy', kind: 'drift', severity: 'warning', check: 'policy', model: 'claude-opus-5-5', windowMinutes: 60, subject: 'job:j1', jobId: 'j1', repo: 'owner/a',
        period: '', threshold: 1, used: 2, cap: 1, unit: 'calls', base: 'drift-policy|policy|job:j1', key: 'drift-policy|policy|job:j1|claude-opus-5-5',
        text: 'The job ran model claude-opus-5-5, which its routing policy does not allow: 2 model calls in 60 minutes.',
      }],
    });
  });

  it('lets a served model through when the policy allows the model the job asked for and it serves it', () => {
    const allowed = (m: string): boolean => m === 'sonnet';
    const r = driftCrossings(rule('policy'), { job, calls: [call('claude-sonnet-5-5', { requestedModel: 'sonnet' }), call('claude-opus-5-5', { requestedModel: 'sonnet' })], allowed, priced: () => true });
    expect(r.crossings.map((c) => c.model)).toEqual(['claude-opus-5-5']);
  });

  it('tests the agent\'s own default as the empty model', () => {
    const asked: string[] = [];
    driftCrossings(rule('policy'), { job, calls: [call('codex:default')], allowed: (m) => { asked.push(m); return true; }, priced: () => true });
    expect(asked).toEqual(['']);
  });

  it('names a model with no price on the day of its call, but not the agent\'s own default', () => {
    const priced = (m: string, at: string): boolean => m === 'claude-opus-5-5' && at.startsWith('2026-12-02');
    const r = driftCrossings(rule('unpriced'), { job, calls: [call('claude-opus-5-5'), call('claude-mystery-9'), call('codex:default')], allowed: () => true, priced });
    expect(r.crossings).toHaveLength(1);
    expect(r.crossings[0]).toMatchObject({ check: 'unpriced', model: 'claude-mystery-9', used: 1, text: 'The job ran model claude-mystery-9, which has no price in the price book: 1 model call in 60 minutes.' });
  });

  it('names a served model that differs from the one the job asked for', () => {
    const calls = [call('claude-sonnet-5-5', { requestedModel: 'sonnet' }), call('claude-haiku-4-5', { requestedModel: 'sonnet' }), call('claude-opus-5-5')];
    const r = driftCrossings(rule('served'), { job, calls, ...everything });
    expect(r.crossings).toHaveLength(1);
    expect(r.crossings[0]).toMatchObject({ check: 'served', model: 'claude-haiku-4-5', text: 'The job asked for model sonnet, and model claude-haiku-4-5 served 1 model call in 60 minutes.' });
  });

  it('looks only at a job in its scope; nothing drifts with no call', () => {
    expect(driftCrossings(rule('unpriced', { scope: { kind: 'repo', repo: 'owner/b' } }), { job, calls: [call('x')], allowed: () => true, priced: () => false })).toEqual({ bases: [], crossings: [] });
    expect(driftCrossings(rule('unpriced'), { job, calls: [], allowed: () => true, priced: () => false })).toEqual({ bases: ['drift-unpriced|unpriced|job:j1'], crossings: [] });
  });

  it('raises once per model while the window holds it, and clears when the window holds no call of it', () => {
    const r = rule('unpriced'), now = '2026-12-02T10:00:00.000Z';
    const gate = { now, lastClearedAt: () => undefined, raisedToday: 0 };
    const input = (models: string[]) => ({ job, calls: models.map((m) => call(m)), allowed: () => true, priced: (m: string) => m === 'claude-opus-5-5' });
    const two = driftCrossings(r, input(['x', 'y']));
    expect(planAlerts(r, two, [], gate).raise.map((c) => c.model)).toEqual(['x', 'y']);
    const open: UsageAlert[] = two.crossings.map((c, i) => ({ id: `a${i}`, ...c, raisedAt: now }));
    expect(planAlerts(r, driftCrossings(r, input(['x', 'y', 'x'])), open, gate)).toEqual({ raise: [], clear: [] });
    expect(planAlerts(r, driftCrossings(r, input(['y', 'claude-opus-5-5'])), open, gate)).toEqual({ raise: [], clear: [{ alert: open[0], why: 'under' }] });
  });
});
