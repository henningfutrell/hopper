// The stage strategy's per-turn switch (issue #3020 part 4, design.md "Routing strategies"): from the turn before's signals,
// each turn goes to the frontier or the efficient model, with the signal that decided it; image input always goes to the
// frontier model; ambiguous turns go where the sensitivity says; the efficient model is used only within the price ratio.
import { describe, expect, it } from 'vitest';
import { NO_SIGNALS, STAGE_DEFAULTS, STAGE_KNOBS, priceRatioMet, stageKnobs, stageStep, type StageState } from '../../src/domain/routing-stage.ts';

const MODELS = { efficient: 'claude-sonnet-5-5', frontier: 'claude-opus-5-5' };
const state = (over: Partial<StageState> = {}): StageState => ({ turn: 2, side: 'efficient', errorTurns: 0, signals: NO_SIGNALS, knobs: STAGE_DEFAULTS, models: MODELS, ...over });

describe('the stage strategy\'s turn', () => {
  it('keeps a routine turn on the efficient model', () => {
    expect(stageStep(state())).toMatchObject({ turn: 2, side: 'efficient', model: 'claude-sonnet-5-5', signal: 'routine', confidence: 1, errorTurns: 0 });
  });

  it('moves a turn after repeated tool errors to the frontier model, and says why', () => {
    const many = stageStep(state({ signals: { ...NO_SIGNALS, toolErrors: 2 } }));
    expect(many).toMatchObject({ side: 'frontier', model: 'claude-opus-5-5', signal: 'tool-errors', errorTurns: 1 });
    expect(many.why).toBe('Turn 2: 2 tool errors in the turn before, so claude-opus-5-5.');
    // one error is ambiguous: balanced keeps the side before, conservative goes frontier, aggressive stays efficient
    const one = { ...NO_SIGNALS, toolErrors: 1 };
    expect(stageStep(state({ signals: one }))).toMatchObject({ side: 'efficient', signal: 'ambiguous' });
    expect(stageStep(state({ signals: one, side: 'frontier' }))).toMatchObject({ side: 'frontier', signal: 'ambiguous' });
    expect(stageStep(state({ signals: one, knobs: stageKnobs({ sensitivity: 'conservative' }) }))).toMatchObject({ side: 'frontier', signal: 'tool-errors' });
    expect(stageStep(state({ signals: one, knobs: stageKnobs({ sensitivity: 'aggressive' }) }))).toMatchObject({ side: 'efficient', signal: 'ambiguous' });
    // an error in two turns in a row is repeated
    expect(stageStep(state({ signals: one, errorTurns: 1 }))).toMatchObject({ side: 'frontier', signal: 'repeated-tool-errors', errorTurns: 2 });
  });

  it('sends image input to the frontier model unless the knob is off, and comes back on passing tests', () => {
    expect(stageStep(state({ signals: { ...NO_SIGNALS, image: true } }))).toMatchObject({ side: 'frontier', signal: 'image' });
    expect(stageStep(state({ signals: { ...NO_SIGNALS, image: true }, knobs: stageKnobs({ imageFrontier: false }) }))).toMatchObject({ side: 'efficient' });
    expect(stageStep(state({ side: 'frontier', signals: { ...NO_SIGNALS, testsPassed: true } }))).toMatchObject({ side: 'efficient', signal: 'tests-passed' });
  });

  it('leans to the frontier model on a compaction and a deep turn, as the sensitivity decides', () => {
    const compacted = { ...NO_SIGNALS, compacted: true };
    expect(stageStep(state({ signals: compacted }))).toMatchObject({ side: 'efficient', signal: 'ambiguous' });
    expect(stageStep(state({ signals: compacted, knobs: stageKnobs({ sensitivity: 'conservative' }) }))).toMatchObject({ side: 'frontier', signal: 'ambiguous' });
    expect(stageStep(state({ signals: compacted, knobs: stageKnobs({ confidence: 0.55 }) }))).toMatchObject({ side: 'frontier', signal: 'compaction' });
    expect(stageStep(state({ turn: 41, knobs: stageKnobs({ confidence: 0.55 }) }))).toMatchObject({ side: 'frontier', signal: 'turn-depth' });
  });

  it('uses the efficient model only within the output price ratio', () => {
    expect(priceRatioMet(MODELS, 0.5)).toBe(true);
    expect(priceRatioMet({ efficient: 'claude-opus-5', frontier: 'claude-opus-5-5' }, 0.5)).toBe(false);
    expect(priceRatioMet({ efficient: 'sonnet', frontier: 'opus' }, 0.5)).toBeUndefined();
    expect(stageStep(state({ models: { efficient: 'claude-opus-5', frontier: 'claude-opus-5-5' } }))).toMatchObject({ side: 'frontier', signal: 'price' });
  });

  it('checks its knobs', () => {
    expect(STAGE_KNOBS.safeParse({ sensitivity: 'balanced', confidence: 0.8, priceRatio: 0.5, imageFrontier: true }).success).toBe(true);
    expect(STAGE_KNOBS.safeParse({ confidence: 0.2 }).success).toBe(false);
    expect(STAGE_KNOBS.safeParse({ sensitivity: 'strict' }).success).toBe(false);
  });
});
