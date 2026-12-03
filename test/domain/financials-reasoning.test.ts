// The financials' reasoning share (issue #3022 part 7): per model, the reasoning tokens over the output tokens of its usage
// events, against the period before, and a reasoning shift when the share rose sharply by the settings' thresholds.
import { describe, expect, it } from 'vitest';
import { financialsReasoning, reasoningShareOf } from '../../src/domain/financials-reasoning.ts';

const T = { riseFactor: 2, minShare: 0.1, minTokens: 1000 };

describe('the financials reasoning share (issue #3022 part 7)', () => {
  it('is the reasoning over the output, and none with no output', () => {
    expect(reasoningShareOf({ output: 200, reasoning: 50 })).toBe(0.25);
    expect(reasoningShareOf({ output: 0, reasoning: 0 })).toBeUndefined();
  });

  it('holds a row per model of either period, the most reasoning first, against the period before', () => {
    const r = financialsReasoning(
      [{ model: 'gpt-5', calls: 4, output: 2000, reasoning: 1000 }, { model: 'claude-opus-5-5', calls: 2, output: 5000, reasoning: 0 }],
      [{ model: 'gpt-5', calls: 3, output: 2000, reasoning: 200 }, { model: 'old-model', calls: 1, output: 100, reasoning: 10 }],
      T,
    );
    expect(r.metered).toBe(true);
    expect(r.thresholds).toEqual(T);
    expect(r.rows.map((x) => x.model)).toEqual(['gpt-5', 'claude-opus-5-5', 'old-model']);
    expect(r.rows[0]).toEqual({ model: 'gpt-5', calls: 4, output: 2000, reasoning: 1000, share: 0.5, previousCalls: 3, previousOutput: 2000, previousReasoning: 200, previousShare: 0.1 });
    expect(r.rows[1]).toMatchObject({ share: 0, previousCalls: 0, previousOutput: 0, previousReasoning: 0 });
    expect(r.rows[1]!.previousShare).toBeUndefined();
    expect(r.rows[2]).toMatchObject({ calls: 0, output: 0, previousShare: 0.1 });
    expect(r.rows[2]!.share).toBeUndefined();
  });

  it('flags a model whose share rose to the rise factor or more, at least the least share, over the least tokens in each period', () => {
    const r = financialsReasoning(
      [
        { model: 'rose', calls: 1, output: 2000, reasoning: 1000 },
        { model: 'new-reasoning', calls: 1, output: 2000, reasoning: 400 },
        { model: 'small-rise', calls: 1, output: 2000, reasoning: 300 },
        { model: 'low', calls: 1, output: 2000, reasoning: 100 },
        { model: 'few', calls: 1, output: 500, reasoning: 400 },
        { model: 'fell', calls: 1, output: 2000, reasoning: 100 },
      ],
      [
        { model: 'rose', calls: 1, output: 2000, reasoning: 200 },
        { model: 'new-reasoning', calls: 1, output: 2000, reasoning: 0 },
        { model: 'small-rise', calls: 1, output: 2000, reasoning: 200 },
        { model: 'low', calls: 1, output: 2000, reasoning: 20 },
        { model: 'few', calls: 1, output: 500, reasoning: 10 },
        { model: 'fell', calls: 1, output: 2000, reasoning: 1000 },
      ],
      T,
    );
    expect(r.shifts.map((s) => s.model)).toEqual(['rose', 'new-reasoning']);
    expect(r.shifts[0]).toEqual({ model: 'rose', share: 0.5, previousShare: 0.1, why: 'Reasoning was 50% of the output, against 10% in the period before. Look for a model, harness or hopper update between the two periods.' });
  });

  it('says so when no usage event is in either period', () => {
    expect(financialsReasoning([], [], T)).toEqual({ metered: false, rows: [], shifts: [], thresholds: T });
  });
});
