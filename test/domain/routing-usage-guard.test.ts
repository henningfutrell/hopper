// The usage guardrails of the routing policy (issue #3020 part 8): whether the rogue prompt rules look at a job's model calls,
// whether a content check may read its prompts, and how many days its usage events are kept. Each only narrows; an admin's
// override widens the org layer. Pure.
import { describe, expect, it } from 'vitest';
import { EMPTY_POLICY, GUARDRAILS, effectivePolicy, policyChoice, usageGuardOf, type PolicyOverride, type PolicyRule, type RoutingPolicyRecord } from '../../src/domain/routing-policy.ts';

const NOW = new Date('2026-12-02T12:00:00Z');
const rec = (rules: PolicyRule[], overrides: PolicyOverride[] = []): RoutingPolicyRecord => ({ ...EMPTY_POLICY, version: 1, rules, overrides });
const rule = (over: Partial<PolicyRule> & Pick<PolicyRule, 'name' | 'layer'>): PolicyRule => ({ on: true, match: {}, ...over });
const ASK = { executor: 'claude', model: 'opus', models: { efficient: 'sonnet', frontier: 'opus' } };
const work = { labels: [] as string[] };

describe('the usage guardrails', () => {
  it('turn the rogue prompt rules and content checks off, and a lower layer cannot turn them on again', () => {
    const org = rec([rule({ name: 'quiet', layer: 'org', guard: { promptRules: false, contentChecks: false } })]);
    const user = rec([rule({ name: 'mine', layer: 'user', guard: { promptRules: true, contentChecks: true } })]);
    const p = effectivePolicy({ org, user, userId: 'u1', now: NOW, work });
    expect(p.guard).toMatchObject({ promptRules: false, contentChecks: false, from: { promptRules: 'org/quiet', contentChecks: 'org/quiet' } });
    const r = policyChoice(p, ASK);
    expect(r?.ok && r.decision.usage).toEqual({ promptRules: false, contentChecks: false });
    expect(r?.ok && r.decision.why.join(' ')).toContain('rogue prompt rules are off');
  });

  it('let a user narrow what the org layer allows', () => {
    const user = rec([rule({ name: 'mine', layer: 'user', guard: { contentChecks: false } })]);
    const p = effectivePolicy({ user, userId: 'u1', now: NOW, work });
    expect(p.guard).toMatchObject({ promptRules: true, contentChecks: false, from: { contentChecks: 'user/mine' } });
  });

  it('keep the lowest retention of every layer', () => {
    const org = rec([rule({ name: 'ceiling', layer: 'org', guard: { usageRetentionDays: 30 } })]);
    const user = rec([rule({ name: 'mine', layer: 'user', guard: { usageRetentionDays: 60 } })]);
    expect(effectivePolicy({ org, user, userId: 'u1', now: NOW, work }).guard).toMatchObject({ usageRetentionDays: 30, from: { usageRetentionDays: 'org/ceiling' } });
    const shorter = rec([rule({ name: 'mine', layer: 'user', guard: { usageRetentionDays: 7 } })]);
    const p = effectivePolicy({ org, user: shorter, userId: 'u1', now: NOW, work });
    expect(p.guard.usageRetentionDays).toBe(7);
    const r = policyChoice(p, ASK);
    expect(r?.ok && r.decision.usage).toEqual({ promptRules: true, contentChecks: true, retentionDays: 7 });
  });

  it('are widened for a user only by an admin override', () => {
    const org = rec([rule({ name: 'quiet', layer: 'org', guard: { promptRules: false } })],
      [{ name: 'debug', user: 'u1', widen: { promptRules: true }, reason: 'look at a runaway', expires: '2026-12-03T00:00:00Z', by: 'admin', at: NOW.toISOString() }]);
    expect(effectivePolicy({ org, userId: 'u1', now: NOW, work }).guard.promptRules).toBe(true);
    expect(effectivePolicy({ org, userId: 'u2', now: NOW, work }).guard.promptRules).toBe(false);
  });

  it('leave the decision without them when no usage guardrail is set', () => {
    const org = rec([rule({ name: 'pair', layer: 'org', prefer: { efficient: 'haiku' } })]);
    const r = policyChoice(effectivePolicy({ org, userId: 'u1', now: NOW, work }), ASK);
    expect(r?.ok && r.decision.usage).toBeUndefined();
  });

  it('read as allowed with no decision, and take a retention of 1 to 3650 days', () => {
    expect(usageGuardOf(undefined)).toEqual({ promptRules: true, contentChecks: true });
    expect(usageGuardOf({ usage: { promptRules: false, contentChecks: true, retentionDays: 5 } })).toEqual({ promptRules: false, contentChecks: true, retentionDays: 5 });
    expect(GUARDRAILS.safeParse({ usageRetentionDays: 0 }).success).toBe(false);
    expect(GUARDRAILS.safeParse({ usageRetentionDays: 3651 }).success).toBe(false);
    expect(GUARDRAILS.safeParse({ usageRetentionDays: 14, promptRules: false, contentChecks: false }).success).toBe(true);
  });
});
