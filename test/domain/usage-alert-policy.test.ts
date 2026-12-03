// Usage alerts (issue #3023, part 25): the rules in the policy layers. The org layer is the hopper's record, which only
// the instance admin saves: its rules (an org rule's id starts with `org-`; one scoped to a repository is the project
// layer), the actions a rule may take, and the overrides. Each user's own rules are the user layer: they add rules, and
// can never turn an org rule off. Only an admin's override, with a reason and an expiry, turns one org rule off for one
// user. Pure.
import { describe, expect, it } from 'vitest';
import {
  DEFAULT_ALERT_POLICY, alertPolicyOf, alertPolicyProblem, effectiveAlertRules, effectiveAlertRuleLayers, userAlertRulesProblem, type UsageAlertPolicy,
} from '../../src/domain/usage-alert-policy.ts';
import { DEFAULT_USAGE_ALERTS, type BudgetAlertRule, type UsageAlertRule } from '../../src/domain/usage-alerts.ts';
import type { RunawayAlertRule } from '../../src/domain/usage-alert-runaway.ts';

const budget = (id: string, more: Partial<BudgetAlertRule> = {}): BudgetAlertRule =>
  ({ id, kind: 'budget', on: true, severity: 'warning', scope: { kind: 'all' }, thresholds: [80], cooldownMinutes: 60, dailyCap: 20, ...more });
const runaway = (id: string, action: RunawayAlertRule['action']): RunawayAlertRule =>
  ({ id, kind: 'runaway', on: true, severity: 'warning', scope: { kind: 'all' }, metric: 'calls', limit: 50, windowMinutes: 10, action, cooldownMinutes: 60, dailyCap: 20 });
const now = new Date('2026-12-03T12:00:00.000Z');
const policy = (more: Partial<UsageAlertPolicy> = {}): UsageAlertPolicy => ({ ...DEFAULT_ALERT_POLICY, ...more });
const override = (rule: string, user: string, expires = '2026-12-04T00:00:00.000Z') => ({ name: `quiet-${rule}`, rule, user, reason: 'a load test', expires, by: 'Pat', at: '2026-12-03T00:00:00.000Z' });

describe('the org usage alert policy (issue #3023, part 25)', () => {
  it('holds no rule by default, allows every action and grants no override', () => {
    expect(alertPolicyOf(undefined)).toEqual({ rules: [], actions: ['notify', 'park', 'hold'], overrides: [] });
    expect(alertPolicyOf({ rules: [budget('org-day')] })).toEqual({ rules: [budget('org-day')], actions: ['notify', 'park', 'hold'], overrides: [] });
  });

  it('with no org record, the rules are the user\'s own, as before', () => {
    expect(effectiveAlertRules({ user: undefined, userId: 'u1', now })).toEqual(DEFAULT_USAGE_ALERTS.rules);
    expect(effectiveAlertRules({ org: DEFAULT_ALERT_POLICY, user: { rules: [budget('mine')] }, userId: 'u1', now })).toEqual([budget('mine')]);
  });

  it('puts the org rules first, then the user\'s own', () => {
    const rules = effectiveAlertRules({ org: policy({ rules: [budget('org-day')] }), user: { rules: [budget('mine', { thresholds: [50] })] }, userId: 'u1', now });
    expect(rules.map((r) => r.id)).toEqual(['org-day', 'mine']);
  });

  it('keeps an org rule on that the user\'s record names too: a lower layer cannot turn it off', () => {
    const rules = effectiveAlertRules({ org: policy({ rules: [budget('org-day')] }), user: { rules: [budget('org-day', { on: false })] }, userId: 'u1', now });
    expect(rules).toEqual([budget('org-day')]);
  });

  it('turns an org rule off for the user an unexpired override names, and for no other user', () => {
    const org = policy({ rules: [budget('org-day'), budget('org-month')], overrides: [override('org-day', 'u1')] });
    expect(effectiveAlertRules({ org, user: { rules: [] }, userId: 'u1', now })).toEqual([budget('org-day', { on: false }), budget('org-month')]);
    expect(effectiveAlertRules({ org, user: { rules: [] }, userId: 'u2', now })).toEqual([budget('org-day'), budget('org-month')]);
    // Expired: the org rule is on again.
    expect(effectiveAlertRules({ org, user: { rules: [] }, userId: 'u1', now: new Date('2026-12-04T00:00:00.000Z') })).toEqual([budget('org-day'), budget('org-month')]);
  });

  it('makes a user rule whose action the org does not allow notify only', () => {
    const org = policy({ actions: ['notify', 'hold'] });
    const rules = effectiveAlertRules({ org, user: { rules: [runaway('park-me', 'park'), runaway('hold-me', 'hold')] }, userId: 'u1', now });
    expect(rules).toEqual([runaway('park-me', 'notify'), runaway('hold-me', 'hold')]);
  });

  it('says which layer each rule came from, and why it changed', () => {
    const org = policy({ rules: [budget('org-day')], actions: ['notify'], overrides: [override('org-day', 'u1')] });
    const layers = effectiveAlertRuleLayers({ org, user: { rules: [runaway('mine', 'park'), budget('org-day')] }, userId: 'u1', now });
    expect(layers).toEqual([
      { layer: 'org', rule: budget('org-day', { on: false }), override: 'quiet-org-day' },
      { layer: 'user', rule: runaway('mine', 'notify'), actionCapped: 'park' },
      { layer: 'user', rule: budget('org-day'), shadowed: true },
    ]);
  });

  it('refuses an org rule whose id does not start with org-, an action it does not allow, and actions without notify', () => {
    expect(alertPolicyProblem(policy({ rules: [budget('org-day'), runaway('org-loop', 'park')] }))).toBeUndefined();
    expect(alertPolicyProblem(policy({ rules: [budget('day')] }))).toMatch(/org rule day: its id starts with org-/);
    expect(alertPolicyProblem(policy({ rules: [runaway('org-loop', 'park')], actions: ['notify'] }))).toMatch(/org rule org-loop: the action park is not one the org allows/);
    expect(alertPolicyProblem(policy({ actions: ['park'] }))).toMatch(/notify/);
    expect(alertPolicyProblem(policy({ actions: ['notify', 'notify'] }))).toMatch(/once/);
    expect(alertPolicyProblem(policy({ rules: [budget('org-day'), budget('org-day')] }))).toMatch(/named twice/);
  });

  it('refuses an override of a rule the org does not have', () => {
    expect(alertPolicyProblem(policy({ rules: [budget('org-day')], overrides: [override('org-day', 'u1')] }))).toBeUndefined();
    expect(alertPolicyProblem(policy({ overrides: [override('org-gone', 'u1')] }))).toMatch(/override quiet-org-gone: the org has no rule org-gone/);
  });

  it('refuses a user rule whose id starts with org-', () => {
    const rules: UsageAlertRule[] = [budget('mine')];
    expect(userAlertRulesProblem(rules)).toBeUndefined();
    expect(userAlertRulesProblem([budget('org-mine')])).toMatch(/rule org-mine: an id that starts with org- is the org layer's/);
  });
});
