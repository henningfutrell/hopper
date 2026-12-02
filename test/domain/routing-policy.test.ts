// Routing policy (issue #3020): layered org, project, user and job rules; guardrails narrow from the org ceiling, an
// admin's override widens it, preferences take the most specific layer; a guardrail that leaves no model refuses. Pure.
import { describe, expect, it } from 'vitest';
import {
  EMPTY_POLICY, ORG_RULES, OVERRIDE_BODY, USER_RULES, effectivePolicy, policyChoice, rolledBack, savedPolicy,
  type PolicyAsk, type PolicyOverride, type PolicyRule, type RoutingPolicyRecord,
} from '../../src/domain/routing-policy.ts';

const NOW = new Date('2026-12-02T12:00:00Z');
const rec = (rules: PolicyRule[], overrides: PolicyOverride[] = []): RoutingPolicyRecord => ({ ...EMPTY_POLICY, version: 1, rules, overrides });
const rule = (over: Partial<PolicyRule> & Pick<PolicyRule, 'name' | 'layer'>): PolicyRule => ({ on: true, match: {}, ...over });
const ask = (over: Partial<PolicyAsk> = {}): PolicyAsk => ({ executor: 'claude', model: '', tiers: { efficient: 'sonnet', frontier: '' }, ...over });
const choose = (org: PolicyRule[], user: PolicyRule[] = [], a: Partial<PolicyAsk> = {}, work = { repo: 'o/r', labels: [] as string[] }, overrides: PolicyOverride[] = []) =>
  policyChoice(effectivePolicy({ org: rec(org, overrides), user: rec(user), userId: 'u1', work, now: NOW }), ask(a));

describe('effectivePolicy and policyChoice', () => {
  it('with no rule changes nothing', () => {
    expect(choose([])).toBeUndefined();
    expect(choose([rule({ name: 'off', layer: 'org', on: false, guard: { frontier: false } })])).toBeUndefined();
  });

  it('lets a user rule narrow an org rule but never widen it', () => {
    const org = [rule({ name: 'ceiling', layer: 'org', guard: { models: ['sonnet', 'opus'] } })];
    const narrowed = choose(org, [rule({ name: 'mine', layer: 'user', guard: { models: ['sonnet'] } })], { model: 'opus' });
    expect(narrowed).toMatchObject({ ok: true, decision: { model: 'sonnet' } });
    const widened = choose(org, [rule({ name: 'wide', layer: 'user', guard: { models: ['*'] } })], { model: 'haiku' });
    expect(widened).toMatchObject({ ok: true, decision: { model: 'sonnet' } });
    expect(widened?.ok && widened.decision.why.join(' ')).toContain('org/ceiling allows sonnet, opus');
    // frontier off in the org layer stays off whatever the user says
    const off = choose([rule({ name: 'no-frontier', layer: 'org', guard: { frontier: false } })], [rule({ name: 'on', layer: 'user', guard: { frontier: true } })], { model: '', tier: 'frontier' });
    expect(off).toMatchObject({ ok: true, decision: { model: 'sonnet' } });
  });

  it('lets an admin override widen the org rule for its user until it expires', () => {
    const org = [rule({ name: 'ceiling', layer: 'org', guard: { models: ['sonnet'] } })];
    const grant = (expires: string, user = 'u1'): PolicyOverride => ({ name: 'opus-for-u1', user, widen: { models: ['sonnet', 'opus'] }, reason: 'a hard migration', expires, by: 'admin', at: NOW.toISOString() });
    const live = choose(org, [], { model: 'opus' }, undefined, [grant('2026-12-03T00:00:00Z')]);
    expect(live).toMatchObject({ ok: true, decision: { model: 'opus' } });
    expect(live?.ok && live.decision.fired).toContainEqual({ layer: 'org', rule: 'opus-for-u1', kind: 'override' });
    expect(choose(org, [], { model: 'opus' }, undefined, [grant('2026-12-01T00:00:00Z')])).toMatchObject({ ok: true, decision: { model: 'sonnet' } });
    expect(choose(org, [], { model: 'opus' }, undefined, [grant('2026-12-03T00:00:00Z', 'u2')])).toMatchObject({ ok: true, decision: { model: 'sonnet' } });
  });

  it('refuses a job when the guardrails leave no model, with the reason', () => {
    const r = choose([rule({ name: 'ceiling', layer: 'org', guard: { models: ['sonnet'] } })], [rule({ name: 'mine', layer: 'user', guard: { models: ['haiku'] } })], { model: 'opus' });
    expect(r).toMatchObject({ ok: false });
    expect(r && !r.ok && r.refused).toMatch(/allows no model.*org\/ceiling allows sonnet; user\/mine allows haiku/);
  });

  it('refuses an executor the guardrails do not allow', () => {
    const r = choose([rule({ name: 'harness', layer: 'org', guard: { harnesses: ['herdr-claude'] } })]);
    expect(r && !r.ok && r.refused).toContain('refuses executor claude: guardrail org/harness allows herdr-claude');
  });

  it('takes preferences from the most specific layer, and the first matching rule in a layer', () => {
    const org = [
      rule({ name: 'pair', layer: 'org', prefer: { efficient: 'haiku', effort: 'medium' } }),
      rule({ name: 'proj', layer: 'project', match: { repo: 'o/*' }, prefer: { efficient: 'sonnet' } }),
      rule({ name: 'proj-late', layer: 'project', match: { repo: 'o/r' }, prefer: { efficient: 'other' } }),
    ];
    const r = choose(org, [rule({ name: 'mine', layer: 'user', prefer: { effort: 'high' } })], { model: 'sonnet', tier: 'efficient' }, { repo: 'o/r', labels: ['hopper:effort-low'] });
    expect(r).toMatchObject({ ok: true, decision: { model: 'sonnet', effort: { value: 'low', applied: false } } });
    expect(r?.ok && r.decision.fired.map((f) => `${f.layer}/${f.rule}`)).toEqual(['org/pair', 'project/proj', 'user/mine', 'job/hopper:effort-low']);
  });

  it('caps the effort per model and serves fast mode at standard speed, or blocks it', () => {
    const cap = choose([rule({ name: 'cap', layer: 'org', guard: { maxEffort: { 'opus*': 'medium' }, fastMode: 'standard' }, prefer: { effort: 'max', speed: 'fast' } })], [], { model: 'opus-4' });
    expect(cap).toMatchObject({ ok: true, decision: { effort: { value: 'medium' }, speed: { value: 'standard', applied: false } } });
    const block = choose([rule({ name: 'no-fast', layer: 'org', guard: { fastMode: 'block' } })], [], {}, { repo: 'o/r', labels: ['hopper:speed-fast'] });
    expect(block && !block.ok && block.refused).toContain('blocks fast mode');
  });

  it('takes the lowest job caps of every layer', () => {
    const r = choose([rule({ name: 'org-cap', layer: 'org', guard: { jobCostUsd: 20 } })], [rule({ name: 'mine', layer: 'user', guard: { jobCostUsd: 5, jobTokens: 100 } })]);
    expect(r).toMatchObject({ ok: true, decision: { budget: { jobCostUsd: 5, jobTokens: 100 } } });
  });
});

describe('saved versions and rollback', () => {
  it('keeps each save as a version and rolls back as a new one', () => {
    const a = savedPolicy(undefined, { rules: [rule({ name: 'a', layer: 'org', guard: { frontier: false } })], overrides: [] }, 't1', 'admin');
    const b = savedPolicy(a, { rules: [], overrides: [] }, 't2', 'admin');
    expect(b.version).toBe(2);
    const back = rolledBack(b, 1, 't3', 'admin');
    expect(back).toMatchObject({ version: 3, rules: [{ name: 'a' }] });
    expect(back?.history.map((h) => h.version)).toEqual([1, 2, 3]);
    expect(rolledBack(b, 9, 't3', 'admin')).toBeUndefined();
  });
});

describe('schemas', () => {
  it('keeps each record to its layers and asks a project rule for its repository', () => {
    expect(ORG_RULES.safeParse([{ name: 'x', layer: 'user', prefer: { effort: 'low' } }]).success).toBe(false);
    expect(USER_RULES.safeParse([{ name: 'x', layer: 'org', prefer: { effort: 'low' } }]).success).toBe(false);
    expect(ORG_RULES.safeParse([{ name: 'p', layer: 'project', guard: { frontier: false } }]).success).toBe(false);
    expect(ORG_RULES.safeParse([{ name: 'p', layer: 'org' }]).success).toBe(false);
    expect(ORG_RULES.safeParse([{ name: 'a', layer: 'org', guard: {} }, { name: 'a', layer: 'org', guard: {} }]).success).toBe(false);
    expect(ORG_RULES.parse([{ name: 'p', layer: 'project', match: { repo: 'o/r' }, guard: { frontier: false } }])[0]).toMatchObject({ on: true });
    expect(OVERRIDE_BODY.safeParse({ name: 'o', widen: {}, reason: 'r', expires: '2026-12-03T00:00:00Z' }).success).toBe(false);
  });
});
