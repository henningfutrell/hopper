// A `stage` shadow run per turn (issue #3020 part 9): a job that runs another strategy, sampled for a `stage` shadow run,
// records at each turn the model `stage` would have chosen, where its executor starts each turn; elsewhere the per-turn
// shadow is advisory only. The savings count the shadow turns apart from the turns that ran. Pure.
import { describe, expect, it } from 'vitest';
import { EMPTY_POLICY, effectivePolicy, policyChoice, type PolicyRule, type RoutingPolicyRecord } from '../../src/domain/routing-policy.ts';
import { routingSavings } from '../../src/domain/routing-savings.ts';

const NOW = new Date('2026-12-02T12:00:00Z');
const rec = (rules: PolicyRule[]): RoutingPolicyRecord => ({ ...EMPTY_POLICY, version: 1, rules });
const ASK = { executor: 'codex', model: 'opus', models: { efficient: 'sonnet', frontier: 'opus' } };
const policy = (prefer: PolicyRule['prefer']) => effectivePolicy({ user: rec([{ name: 'mine', layer: 'user', on: true, match: {}, prefer }]), userId: 'u1', now: NOW, work: { labels: [] } });

describe('a stage shadow run per turn', () => {
  it('keeps the stage knobs and models on the shadow, applied where the executor starts each turn', () => {
    const r = policyChoice(policy({ strategy: 'fixed', shadow: { strategy: 'stage', sample: 1 }, stage: { sensitivity: 'conservative' } }), { ...ASK, points: ['start', 'turn'] });
    expect(r?.ok && r.decision.shadow).toMatchObject({
      strategy: 'stage', side: 'efficient', model: 'sonnet', same: false,
      turn: { applied: true }, stage: { sensitivity: 'conservative', confidence: 0.7, models: { efficient: 'sonnet', frontier: 'opus' } },
    });
    expect(r?.ok && r.decision.shadow?.turn?.why).toMatch(/recorded before each one/);
  });

  it('says the per-turn shadow is advisory only where the executor takes a model only at its start', () => {
    const r = policyChoice(policy({ strategy: 'fixed', shadow: { strategy: 'stage', sample: 1 } }), { ...ASK, points: ['start'] });
    expect(r?.ok && r.decision.shadow?.turn).toEqual({ applied: false, why: expect.stringMatching(/^advisory only: executor codex takes a model only at a job's start/) });
  });

  it('records no per-turn shadow when the job runs stage itself, or the shadow is another strategy', () => {
    const same = policyChoice(policy({ strategy: 'stage', shadow: { strategy: 'stage', sample: 1 } }), { ...ASK, points: ['start', 'turn'] });
    expect(same?.ok && same.decision.shadow?.turn).toBeUndefined();
    const other = policyChoice(policy({ strategy: 'stage', shadow: { strategy: 'fixed', sample: 1 } }), { ...ASK, points: ['start', 'turn'] });
    expect(other?.ok && other.decision.shadow?.turn).toBeUndefined();
  });

  it('counts shadow turns apart from the turns that ran', () => {
    const s = routingSavings([], () => undefined, [
      { side: 'efficient', signal: 'routine' }, { side: 'frontier', signal: 'tool-errors', shadow: true }, { side: 'efficient', signal: 'routine', shadow: true },
    ]);
    expect(s.turns).toEqual({ efficient: 1, frontier: 0, signals: { routine: 1 } });
    expect(s.shadowTurns).toEqual({ efficient: 1, frontier: 1, signals: { routine: 1, 'tool-errors': 1 } });
  });
});
