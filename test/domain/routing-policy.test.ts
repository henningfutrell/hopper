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
const ask = (over: Partial<PolicyAsk> = {}): PolicyAsk => ({ executor: 'claude', model: '', models: { efficient: 'sonnet', frontier: '' }, ...over });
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
    const off = choose([rule({ name: 'no-frontier', layer: 'org', guard: { frontier: false } })], [rule({ name: 'on', layer: 'user', guard: { frontier: true } })], { model: '', choice: 'strong' });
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
    const r = choose([rule({ name: 'harness', layer: 'org', guard: { executors: ['herdr-claude'] } })]);
    expect(r && !r.ok && r.refused).toContain('refuses executor claude: guardrail org/harness allows herdr-claude');
  });

  it('takes preferences from the most specific layer, and the first matching rule in a layer', () => {
    const org = [
      rule({ name: 'pair', layer: 'org', prefer: { efficient: 'haiku', effort: 'medium' } }),
      rule({ name: 'proj', layer: 'project', match: { repo: 'o/*' }, prefer: { efficient: 'sonnet' } }),
      rule({ name: 'proj-late', layer: 'project', match: { repo: 'o/r' }, prefer: { efficient: 'other' } }),
    ];
    const r = choose(org, [rule({ name: 'mine', layer: 'user', prefer: { effort: 'high' } })], { model: 'sonnet', choice: 'cheap' }, { repo: 'o/r', labels: ['hopper:effort-low'] });
    expect(r).toMatchObject({ ok: true, decision: { model: 'sonnet', effort: { value: 'low', applied: false } } });
    expect(r?.ok && r.decision.fired.map((f) => `${f.layer}/${f.rule}`)).toEqual(['org/pair', 'project/proj', 'user/mine', 'job/hopper:effort-low']);
  });

  it('caps the effort per model and serves fast mode at standard speed, or blocks it', () => {
    const cap = choose([rule({ name: 'cap', layer: 'org', guard: { maxEffort: { 'opus*': 'medium' }, fastMode: 'standard' }, prefer: { effort: 'max', speed: 'fast' } })], [], { model: 'opus-4' });
    expect(cap).toMatchObject({ ok: true, decision: { effort: { value: 'medium' }, speed: { value: 'standard', applied: false } } });
    const block = choose([rule({ name: 'no-fast', layer: 'org', guard: { fastMode: 'block' } })], [], {}, { repo: 'o/r', labels: ['hopper:speed-fast'] });
    expect(block && !block.ok && block.refused).toContain('blocks fast mode');
  });

  it('takes the lowest job cap of every layer, in tokens', () => {
    const r = choose([rule({ name: 'org-cap', layer: 'org', guard: { jobTokens: 2000 } })], [rule({ name: 'mine', layer: 'user', guard: { jobTokens: 100 } })]);
    expect(r).toMatchObject({ ok: true, decision: { budget: { jobTokens: 100 } } });
    expect(r?.ok && r.decision.budget).toEqual({ jobTokens: 100 });
  });
});

describe('strategies and shadow runs (part 3)', () => {
  const models = { efficient: 'sonnet', frontier: 'opus' };

  it('with no strategy named, behaves as model routing chose (tiered) and records no strategy', () => {
    const r = choose([rule({ name: 'cap', layer: 'org', guard: { jobTokens: 20_000 } })], [], { model: 'opus', choice: 'strong', models });
    expect(r).toMatchObject({ ok: true, decision: { model: 'opus' } });
    expect(r?.ok && r.decision.strategy).toBeUndefined();
    expect(r?.ok && r.decision.shadow).toBeUndefined();
  });

  it('starts on the strategy\'s model and records the strategy, the side, why and that it was applied', () => {
    const esc = [rule({ name: 'cheap-first', layer: 'org', prefer: { strategy: 'escalation' } })];
    const r = choose(esc, [], { model: 'opus', choice: 'strong', models });
    expect(r).toMatchObject({ ok: true, decision: { model: 'sonnet', strategy: { name: 'escalation', side: 'efficient', applied: true, needs: ['start'] } } });
    expect(r?.ok && r.decision.why.join(' ')).toContain('Strategy escalation (org/cheap-first)');
    const after = choose(esc, [], { model: 'sonnet', choice: 'cheap', models, earlier: { jobId: 'j1', status: 'failed', side: 'efficient' } });
    expect(after).toMatchObject({ ok: true, decision: { model: 'opus', strategy: { side: 'frontier', escalated: true } } });
  });

  it('keeps a strategy\'s choice within the guardrails', () => {
    const r = choose([rule({ name: 'no-frontier', layer: 'org', guard: { frontier: false }, prefer: { strategy: 'fixed' } })], [], { models });
    expect(r).toMatchObject({ ok: true, decision: { model: 'sonnet', strategy: { name: 'fixed', side: 'frontier' } } });
  });

  it('applies the stage strategy at each turn of a print-mode job, with its knobs and its models within the guardrails (part 4)', () => {
    const stage = [rule({ name: 'stage', layer: 'org', prefer: { strategy: 'stage', stage: { sensitivity: 'conservative' } } })];
    const r = choose(stage, [], { executor: 'codex', model: 'opus', choice: 'strong', models, points: ['start', 'resume', 'turn'] });
    expect(r).toMatchObject({ ok: true, decision: { model: 'sonnet', strategy: {
      name: 'stage', side: 'efficient', needs: ['start', 'resume', 'turn'], applied: true, turn: { applied: true },
      stage: { sensitivity: 'conservative', confidence: 0.7, imageFrontier: true, models: { efficient: 'sonnet', frontier: 'opus' } },
    } } });
    // an interactive pane takes a model only at its start, and no proxy is on: per-turn choices are advisory only
    const pane = choose(stage, [], { executor: 'herdr-claude', models, points: ['start'] });
    expect(pane).toMatchObject({ ok: true, decision: { strategy: { applied: true, turn: { applied: false } } } });
    expect(pane?.ok && pane.decision.strategy?.turn?.why).toBe('advisory only: executor herdr-claude takes a model only at a job\'s start (an interactive pane), and no pass-through proxy is on.');
    // frontier models off: the stage's frontier model is the efficient one
    const off = choose([rule({ name: 'no-frontier', layer: 'org', guard: { frontier: false }, prefer: { strategy: 'stage' } })], [], { executor: 'codex', models, points: ['turn'] });
    expect(off).toMatchObject({ ok: true, decision: { strategy: { stage: { models: { efficient: 'sonnet', frontier: 'sonnet' } } } } });
  });

  it('lets a user preference pick another strategy than the org one', () => {
    const r = choose([rule({ name: 'org', layer: 'org', prefer: { strategy: 'fixed' } })], [rule({ name: 'mine', layer: 'user', prefer: { strategy: 'escalation' } })], { models });
    expect(r).toMatchObject({ ok: true, decision: { model: 'sonnet', strategy: { name: 'escalation' } } });
  });

  it('records a sampled shadow run\'s choice and changes nothing', () => {
    const shadow = [rule({ name: 'watch', layer: 'org', prefer: { shadow: { strategy: 'escalation', sample: 1 } } })];
    const r = choose(shadow, [], { model: 'opus', choice: 'strong', models, sample: 'o/r#1' });
    expect(r).toMatchObject({ ok: true, decision: { model: 'opus', shadow: { strategy: 'escalation', model: 'sonnet', side: 'efficient', same: false } } });
    expect(r?.ok && r.decision.strategy).toBeUndefined();
    // a shadow run outside its sample records nothing; one whose choice the guardrails move records the model they keep
    const none = choose([rule({ name: 'watch', layer: 'org', prefer: { shadow: { strategy: 'escalation', sample: 0 } } })], [], { model: 'opus', choice: 'strong', models, sample: 'o/r#1' });
    expect(none?.ok && none.decision.shadow).toBeUndefined();
    const kept = choose([rule({ name: 'w', layer: 'org', guard: { models: ['opus'] }, prefer: { shadow: { strategy: 'escalation', sample: 1 } } })], [], { model: 'opus', choice: 'strong', models: { efficient: 'sonnet', frontier: 'opus' }, sample: 'k' });
    expect(kept).toMatchObject({ ok: true, decision: { model: 'opus', shadow: { strategy: 'escalation', model: 'opus', same: true } } });
  });

  it('checks the strategy and shadow preferences', () => {
    expect(ORG_RULES.safeParse([{ name: 's', layer: 'org', prefer: { strategy: 'switchyard' } }]).success).toBe(false);
    expect(ORG_RULES.safeParse([{ name: 's', layer: 'org', prefer: { strategy: 'stage', stage: { sensitivity: 'conservative', confidence: 0.8 } } }]).success).toBe(true);
    expect(ORG_RULES.safeParse([{ name: 's', layer: 'org', prefer: { strategy: 'stage', stage: { priceRatio: 0.4 } } }]).success).toBe(false);
    expect(ORG_RULES.safeParse([{ name: 's', layer: 'org', prefer: { stage: { sensitivity: 'strict' } } }]).success).toBe(false);
    expect(ORG_RULES.safeParse([{ name: 's', layer: 'org', prefer: { shadow: { strategy: 'fixed', sample: 2 } } }]).success).toBe(false);
    expect(ORG_RULES.safeParse([{ name: 's', layer: 'org', prefer: { strategy: 'escalation', shadow: { strategy: 'fixed' } } }]).success).toBe(true);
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
