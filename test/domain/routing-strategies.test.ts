// Routing strategies (issue #3020 part 3, design.md "Routing strategies"): each strategy is a pure function from the job's
// state to a model choice, behind one seam; `fixed`, `tiered` and `escalation` ship; a shadow run is sampled by a stable
// hash of the job's key, so the same key is always in or always out.
import { describe, expect, it } from 'vitest';
import { STRATEGIES, STRATEGY_NAMES, shadowSampled, strategyNamed, type StrategyState } from '../../src/domain/routing-strategies.ts';

const state = (over: Partial<StrategyState> = {}): StrategyState => ({ asked: '', models: { efficient: 'sonnet', frontier: 'opus' }, ...over });

describe('routing strategies', () => {
  it('ships fixed, tiered and escalation behind one seam, each applied at a job start, and stage at each turn', () => {
    expect(STRATEGY_NAMES).toEqual(['fixed', 'tiered', 'escalation', 'stage']);
    for (const n of ['fixed', 'tiered', 'escalation']) expect(strategyNamed(n)).toMatchObject({ name: n, needs: ['start'] });
    expect(strategyNamed('stage')).toMatchObject({ needs: ['start', 'resume', 'turn'] });
    expect(strategyNamed('switchyard')).toBeUndefined();
  });

  it('stage starts on the efficient model, and the item\'s own model wins', () => {
    expect(STRATEGIES.stage.choose(state({ choice: 'strong' }))).toMatchObject({ side: 'efficient', model: 'sonnet' });
    expect(STRATEGIES.stage.choose(state({ itemModel: 'haiku' }))).toMatchObject({ model: 'haiku' });
  });

  it('fixed starts every job on the frontier model, whatever model routing chose', () => {
    expect(STRATEGIES.fixed.choose(state({ choice: 'cheap', asked: 'sonnet' }))).toMatchObject({ side: 'frontier', model: 'opus' });
    expect(STRATEGIES.fixed.choose(state({ itemModel: 'haiku' }))).toMatchObject({ model: 'haiku' });
  });

  it('tiered keeps model routing\'s choice as it is, and the asked model when there is no choice', () => {
    expect(STRATEGIES.tiered.choose(state({ choice: 'cheap', asked: 'sonnet' }))).toMatchObject({ side: 'efficient', model: 'sonnet' });
    expect(STRATEGIES.tiered.choose(state({ choice: 'strong', asked: '' }))).toMatchObject({ side: 'frontier', model: 'opus' });
    expect(STRATEGIES.tiered.choose(state({ asked: 'haiku' }))).toEqual(expect.objectContaining({ model: 'haiku' }));
    expect(STRATEGIES.tiered.choose(state({ asked: 'haiku' })).side).toBeUndefined();
  });

  it('escalation starts on the efficient model and moves the item to the frontier model after a failure, and keeps it there', () => {
    const first = STRATEGIES.escalation.choose(state({ choice: 'strong' }));
    expect(first).toMatchObject({ side: 'efficient', model: 'sonnet' });
    expect(first.escalated).toBeUndefined();
    const failed = STRATEGIES.escalation.choose(state({ earlier: { jobId: 'j1', status: 'failed', side: 'efficient' } }));
    expect(failed).toMatchObject({ side: 'frontier', model: 'opus', escalated: true });
    expect(failed.why).toContain('j1');
    // the item stays on the frontier model once escalated, and a done earlier job does not escalate
    expect(STRATEGIES.escalation.choose(state({ earlier: { jobId: 'j2', status: 'done', side: 'frontier', escalated: true } }))).toMatchObject({ side: 'frontier', escalated: true });
    expect(STRATEGIES.escalation.choose(state({ earlier: { jobId: 'j3', status: 'done', side: 'efficient' } }))).toMatchObject({ side: 'efficient' });
    // model routing's own escalation counts too
    expect(STRATEGIES.escalation.choose(state({ choice: 'strong', escalatedBy: 'j4' }))).toMatchObject({ side: 'frontier', escalated: true });
  });

  it('lets the item\'s own model win over every strategy', () => {
    for (const n of STRATEGY_NAMES) expect(STRATEGIES[n].choose(state({ itemModel: 'haiku', choice: 'cheap' })).model).toBe('haiku');
  });

  it('samples a shadow run by a stable hash of the key', () => {
    expect(shadowSampled('k', 0)).toBe(false);
    expect(shadowSampled('k', 1)).toBe(true);
    expect(shadowSampled(undefined, 0.1)).toBe(true);
    const keys = Array.from({ length: 1000 }, (_, i) => `owner/repo#${i}`);
    const inSample = keys.filter((k) => shadowSampled(k, 0.25)).length;
    expect(inSample).toBeGreaterThan(180);
    expect(inSample).toBeLessThan(320);
    for (const k of keys.slice(0, 20)) expect(shadowSampled(k, 0.25)).toBe(shadowSampled(k, 0.25));
  });
});
