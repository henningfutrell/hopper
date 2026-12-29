// Routing policy budgets (issue #3020 part 5): a guardrail's day and month caps, in tokens. An org or user rule's cap counts
// all the user's jobs; a project rule's counts the jobs of the repositories its match names. Every cap of every layer
// holds, so a lower layer only narrows; an admin's override widens the org's. A waiting job is held while one it is under
// is reached. Pure.
import { describe, expect, it } from 'vitest';
import { EMPTY_POLICY, GUARDRAILS, effectivePolicy, policyChoice, type Guardrails, type PolicyOverride, type PolicyRule } from '../../src/domain/routing-policy.ts';
import { spendCapHold, type SpendCap } from '../../src/domain/routing-budgets.ts';

const NOW = new Date('2026-12-02T12:00:00Z');
const rule = (over: Partial<PolicyRule> & Pick<PolicyRule, 'name' | 'layer'>): PolicyRule => ({ on: true, match: {}, ...over });
const policy = (org: PolicyRule[], user: PolicyRule[] = [], repo = 'owner/a', overrides: PolicyOverride[] = []) =>
  effectivePolicy({ org: { ...EMPTY_POLICY, version: 1, rules: org, overrides }, user: { ...EMPTY_POLICY, version: 1, rules: user }, userId: 'u1', work: { repo, labels: [] }, now: NOW });
const spend = (total: number, repos: Record<string, number> = {}) => ({
  total: { tokens: total }, repos: Object.fromEntries(Object.entries(repos).map(([r, t]) => [r, { tokens: t }])),
});

describe('routing policy budgets', () => {
  it('keeps each day and month cap with its layer, rule and scope', () => {
    const p = policy(
      [rule({ name: 'ceiling', layer: 'org', guard: { dayTokens: 5000, monthTokens: 1_000_000 } }), rule({ name: 'shed', layer: 'project', match: { repo: 'owner/*' }, guard: { dayTokens: 1000 } })],
      [rule({ name: 'mine', layer: 'user', guard: { monthTokens: 50_000 } })],
    );
    expect(p.guard.spend).toEqual<SpendCap[]>([
      { layer: 'org', rule: 'ceiling', scope: 'user', period: 'day', limit: 5000 },
      { layer: 'org', rule: 'ceiling', scope: 'user', period: 'month', limit: 1_000_000 },
      { layer: 'project', rule: 'shed', scope: 'project', repo: 'owner/*', period: 'day', limit: 1000 },
      { layer: 'user', rule: 'mine', scope: 'user', period: 'month', limit: 50_000 },
    ]);
    const c = policyChoice(p, { executor: 'claude', model: '', models: { efficient: 'sonnet', frontier: '' } });
    expect(c).toMatchObject({ ok: true, decision: { spend: p.guard.spend } });
    expect(c?.ok && c.decision.why.join(' ')).toContain("Guardrail org/ceiling caps the user's day at 5,000 tokens.");
    expect(c?.ok && c.decision.why.join(' ')).toContain('Guardrail project/shed caps the day of owner/* at 1,000 tokens.');
  });

  it('lets an admin override widen the org cap, and a user cap still narrows', () => {
    const org = [rule({ name: 'ceiling', layer: 'org', guard: { dayTokens: 5000 } })];
    const grant: PolicyOverride = { name: 'more', user: 'u1', widen: { dayTokens: 20_000 }, reason: 'a release week', expires: '2026-12-03T00:00:00Z', by: 'admin', at: NOW.toISOString() };
    expect(policy(org, [], 'owner/a', [grant]).guard.spend).toEqual([{ layer: 'org', rule: 'ceiling', scope: 'user', period: 'day', limit: 20_000 }]);
    const user = [rule({ name: 'mine', layer: 'user', guard: { dayTokens: 50_000 } })];
    expect(policy(org, user).guard.spend.map((s) => s.limit)).toEqual([5000, 50_000]);
    expect(spendCapHold(policy(org, user).guard.spend, 'owner/a', { day: { day: '2026-12-02', ...spend(6000) } })).toMatch(/org\/ceiling/);
  });

  it('holds a job while a cap it is under is reached, and says why', () => {
    const caps = policy([rule({ name: 'ceiling', layer: 'org', guard: { dayTokens: 1000 } }), rule({ name: 'shed', layer: 'project', match: { repo: 'owner/*' }, guard: { monthTokens: 2000 } })]).guard.spend;
    expect(spendCapHold(caps, 'owner/a', { day: { day: '2026-12-02', ...spend(999) } })).toBeUndefined();
    expect(spendCapHold(caps, 'owner/a', { day: { day: '2026-12-02', ...spend(1610) } })).toBe(
      "Held by the routing policy: guardrail org/ceiling caps the user's day at 1,000 tokens, and the jobs used it on 2026-12-02 (UTC). No job it covers starts until the next UTC day, or until an admin raises the cap.",
    );
    // a project cap counts only the repositories it matches
    const month = (repos: Record<string, number>) => ({ month: { month: '2026-12', ...spend(9000, repos) } });
    expect(spendCapHold(caps, 'owner/a', month({ 'owner/a': 1500, 'other/x': 7500 }))).toBeUndefined();
    expect(spendCapHold(caps, 'owner/a', month({ 'owner/a': 1500, 'owner/b': 600 }))).toBe(
      'Held by the routing policy: guardrail project/shed caps the month of owner/* at 2,000 tokens, and their jobs used it in 2026-12 (UTC). No job it covers starts until the next UTC month, or until an admin raises the cap.',
    );
    // a period not read holds nothing
    expect(spendCapHold(caps, 'owner/a', {})).toBeUndefined();
  });

  it('takes the caps in the guardrails schema, in tokens only', () => {
    expect(GUARDRAILS.safeParse({ dayTokens: 1000, monthTokens: 0 }).success).toBe(true);
    expect(GUARDRAILS.safeParse({ dayTokens: 1.5 }).success).toBe(false);
    expect(GUARDRAILS.safeParse({ dayCostUsd: 1.5 }).success).toBe(false);
    expect(GUARDRAILS.safeParse({ monthCostUsd: 20 }).success).toBe(false);
  });

  // Issue #3499: a rule kept with a dollar cap until the migration rewrites it caps nothing by it.
  it('sets no cap from a dollar cap a rule kept before issue #3499 still holds', () => {
    const kept = { dayCostUsd: 5, monthCostUsd: 50, dayTokens: 1000 } as Guardrails;
    expect(policy([rule({ name: 'ceiling', layer: 'org', guard: kept })]).guard.spend).toEqual([{ layer: 'org', rule: 'ceiling', scope: 'user', period: 'day', limit: 1000 }]);
  });
});
