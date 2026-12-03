// Routing policy budgets (issue #3020 part 5): a guardrail's day and month caps, in tokens or estimated cost. An org or user
// rule's cap counts all the user's jobs; a project rule's counts the jobs of the repositories its match names. Every cap of
// every layer holds, so a lower layer only narrows; an admin's override widens the org's. A waiting job is held while one
// it is under is reached. Pure.
import { describe, expect, it } from 'vitest';
import { EMPTY_POLICY, GUARDRAILS, effectivePolicy, policyChoice, type PolicyOverride, type PolicyRule } from '../../src/domain/routing-policy.ts';
import { spendCapHold, type SpendCap } from '../../src/domain/routing-budgets.ts';

const NOW = new Date('2026-12-02T12:00:00Z');
const rule = (over: Partial<PolicyRule> & Pick<PolicyRule, 'name' | 'layer'>): PolicyRule => ({ on: true, match: {}, ...over });
const policy = (org: PolicyRule[], user: PolicyRule[] = [], repo = 'owner/a', overrides: PolicyOverride[] = []) =>
  effectivePolicy({ org: { ...EMPTY_POLICY, version: 1, rules: org, overrides }, user: { ...EMPTY_POLICY, version: 1, rules: user }, userId: 'u1', work: { repo, labels: [] }, now: NOW });
const spend = (total: number, repos: Record<string, number> = {}) => ({
  total: { tokens: total, costUsd: total / 1000 }, repos: Object.fromEntries(Object.entries(repos).map(([r, t]) => [r, { tokens: t, costUsd: t / 1000 }])),
});

describe('routing policy budgets', () => {
  it('keeps each day and month cap with its layer, rule and scope', () => {
    const p = policy(
      [rule({ name: 'ceiling', layer: 'org', guard: { dayCostUsd: 5, monthTokens: 1_000_000 } }), rule({ name: 'shed', layer: 'project', match: { repo: 'owner/*' }, guard: { dayTokens: 1000 } })],
      [rule({ name: 'mine', layer: 'user', guard: { monthCostUsd: 50 } })],
    );
    expect(p.guard.spend).toEqual<SpendCap[]>([
      { layer: 'org', rule: 'ceiling', scope: 'user', period: 'day', unit: 'USD', limit: 5 },
      { layer: 'org', rule: 'ceiling', scope: 'user', period: 'month', unit: 'tokens', limit: 1_000_000 },
      { layer: 'project', rule: 'shed', scope: 'project', repo: 'owner/*', period: 'day', unit: 'tokens', limit: 1000 },
      { layer: 'user', rule: 'mine', scope: 'user', period: 'month', unit: 'USD', limit: 50 },
    ]);
    const c = policyChoice(p, { executor: 'claude', model: '', models: { efficient: 'sonnet', frontier: '' } });
    expect(c).toMatchObject({ ok: true, decision: { spend: p.guard.spend } });
    expect(c?.ok && c.decision.why.join(' ')).toContain("Guardrail org/ceiling caps the user's day at $5.00.");
    expect(c?.ok && c.decision.why.join(' ')).toContain('Guardrail project/shed caps the day of owner/* at 1,000 tokens.');
  });

  it('lets an admin override widen the org cap, and a user cap still narrows', () => {
    const org = [rule({ name: 'ceiling', layer: 'org', guard: { dayCostUsd: 5 } })];
    const grant: PolicyOverride = { name: 'more', user: 'u1', widen: { dayCostUsd: 20 }, reason: 'a release week', expires: '2026-12-03T00:00:00Z', by: 'admin', at: NOW.toISOString() };
    expect(policy(org, [], 'owner/a', [grant]).guard.spend).toEqual([{ layer: 'org', rule: 'ceiling', scope: 'user', period: 'day', unit: 'USD', limit: 20 }]);
    const user = [rule({ name: 'mine', layer: 'user', guard: { dayCostUsd: 50 } })];
    expect(policy(org, user).guard.spend.map((s) => s.limit)).toEqual([5, 50]);
    expect(spendCapHold(policy(org, user).guard.spend, 'owner/a', { day: { day: '2026-12-02', ...spend(6000) } })).toMatch(/org\/ceiling/);
  });

  it('holds a job while a cap it is under is reached, and says why', () => {
    const caps = policy([rule({ name: 'ceiling', layer: 'org', guard: { dayTokens: 1000 } }), rule({ name: 'shed', layer: 'project', match: { repo: 'owner/*' }, guard: { monthCostUsd: 2 } })]).guard.spend;
    expect(spendCapHold(caps, 'owner/a', { day: { day: '2026-12-02', ...spend(999) } })).toBeUndefined();
    expect(spendCapHold(caps, 'owner/a', { day: { day: '2026-12-02', ...spend(1610) } })).toBe(
      "Held by the routing policy: guardrail org/ceiling caps the user's day at 1,000 tokens, and the jobs used it on 2026-12-02 (UTC). No job it covers starts until the next UTC day, or until an admin raises the cap.",
    );
    // a project cap counts only the repositories it matches
    const month = (repos: Record<string, number>) => ({ month: { month: '2026-12', ...spend(9000, repos) } });
    expect(spendCapHold(caps, 'owner/a', month({ 'owner/a': 1500, 'other/x': 7500 }))).toBeUndefined();
    expect(spendCapHold(caps, 'owner/a', month({ 'owner/a': 1500, 'owner/b': 600 }))).toBe(
      'Held by the routing policy: guardrail project/shed caps the month of owner/* at $2.00, and their jobs used it in 2026-12 (UTC). No job it covers starts until the next UTC month, or until an admin raises the cap.',
    );
    // a period not read holds nothing
    expect(spendCapHold(caps, 'owner/a', {})).toBeUndefined();
  });

  it('takes the caps in the guardrails schema', () => {
    expect(GUARDRAILS.safeParse({ dayTokens: 1000, dayCostUsd: 1.5, monthTokens: 0, monthCostUsd: 20 }).success).toBe(true);
    expect(GUARDRAILS.safeParse({ dayTokens: 1.5 }).success).toBe(false);
    expect(GUARDRAILS.safeParse({ monthCostUsd: -1 }).success).toBe(false);
  });
});
