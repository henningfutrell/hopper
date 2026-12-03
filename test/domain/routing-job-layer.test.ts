// The routing policy's job layer through the API (issue #3020 part 6): a direct job's own `routingPolicy` — guardrails that
// only narrow what the org, project and user layers allow, and preferences that win over every other layer. Pure.
import { describe, expect, it } from 'vitest';
import { EMPTY_POLICY, JOB_POLICY, effectivePolicy, policyChoice, type PolicyRule, type RoutingPolicyRecord } from '../../src/domain/routing-policy.ts';
import { directItem } from '../../src/direct-jobs/item.ts';
import type { DirectJob } from '../../src/domain/direct-jobs.ts';

const NOW = new Date('2026-12-02T12:00:00Z');
const rec = (rules: PolicyRule[]): RoutingPolicyRecord => ({ ...EMPTY_POLICY, version: 1, rules });
const rule = (over: Partial<PolicyRule> & Pick<PolicyRule, 'name' | 'layer'>): PolicyRule => ({ on: true, match: {}, ...over });
const ASK = { executor: 'claude', model: 'opus', models: { efficient: 'sonnet', frontier: 'opus' } };

describe('the job layer through the API', () => {
  it('narrows the org ceiling and never widens it', () => {
    const org = rec([rule({ name: 'ceiling', layer: 'org', guard: { models: ['sonnet', 'opus'] } })]);
    const narrowed = policyChoice(effectivePolicy({ org, userId: 'u1', now: NOW, work: { labels: [], job: { guard: { models: ['sonnet'] } } } }), ASK);
    expect(narrowed).toMatchObject({ ok: true, decision: { model: 'sonnet' } });
    expect(narrowed?.ok && narrowed.decision.fired).toContainEqual({ layer: 'job', rule: 'api', kind: 'guardrail' });
    const widened = policyChoice(effectivePolicy({ org, userId: 'u1', now: NOW, work: { labels: [], job: { guard: { models: ['*'], frontier: true } } } }), { ...ASK, model: 'haiku' });
    expect(widened).toMatchObject({ ok: true, decision: { model: 'sonnet' } });
    const frontierOff = effectivePolicy({ org, userId: 'u1', now: NOW, work: { labels: [], job: { guard: { frontier: false } } } });
    expect(frontierOff.guard).toMatchObject({ frontier: false, from: { frontier: 'job/api' } });
  });

  it('takes its preferences over every other layer, labels too', () => {
    const org = rec([rule({ name: 'pair', layer: 'org', prefer: { effort: 'low', efficient: 'haiku' } })]);
    const user = rec([rule({ name: 'mine', layer: 'user', prefer: { effort: 'medium' } })]);
    const p = effectivePolicy({ org, user, userId: 'u1', now: NOW, work: { labels: ['hopper:effort-high'], job: { prefer: { effort: 'max', efficient: 'sonnet' } } } });
    expect(p.prefer).toMatchObject({ effort: 'max', efficient: 'sonnet' });
    expect(p.preferFrom).toMatchObject({ effort: 'job/api', efficient: 'job/api' });
    expect(p.fired).toContainEqual({ layer: 'job', rule: 'api', kind: 'preference' });
  });

  it('alone fires the policy: with no saved rule, its guardrail still refuses a model it leaves out', () => {
    const r = policyChoice(effectivePolicy({ userId: 'u1', now: NOW, work: { labels: [], job: { guard: { models: ['none-such'] } } } }), ASK);
    expect(r && !r.ok && r.refused).toContain('job/api allows none-such');
  });

  it('takes no spend cap: a day or month cap is the user\'s or a project\'s, not one job\'s', () => {
    expect(JOB_POLICY.safeParse({ guard: { dayTokens: 10 } }).success).toBe(false);
    expect(JOB_POLICY.safeParse({ guard: { jobTokens: 10, models: ['sonnet'] }, prefer: { effort: 'high' } }).success).toBe(true);
    expect(JOB_POLICY.safeParse({}).success).toBe(false);
  });

  it('goes from a direct job to its item', () => {
    const d: DirectJob = { id: 'd1', title: 't', brief: 'b', labels: [], authorizations: [], submittedBy: { person: 'p', via: 'api' }, submittedAt: NOW.toISOString(), routingPolicy: { prefer: { effort: 'high' } } };
    expect(directItem(d, 'http://x').routingPolicy).toEqual({ prefer: { effort: 'high' } });
  });
});
