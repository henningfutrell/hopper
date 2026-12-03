// The financials' reasoning share (issue #3022 part 7, design.md "Financials"): from the usage events (issue #3019), per
// model, the reasoning tokens over the output tokens of the range against the period before's, and a **reasoning shift**
// when the share rose sharply — at least the settings' `riseFactor` times the share before, at least `minShare`, over at
// least `minTokens` output tokens in each period. A rise of hidden reasoning tokens is the leak a model, harness or hopper
// update brings; the ledger holds no reasoning count, so the usage events are its source. Counts only. Pure.

/** A reasoning shift: the share rose to at least `riseFactor` times the share before, to at least `minShare`, over at least `minTokens` output tokens in each period. */
export interface ReasoningShiftThresholds { riseFactor: number; minShare: number; minTokens: number }

/** One model's sums of the usage events of a period: its calls, output tokens and the part of them that was reasoning. */
export interface ReasoningSums { model: string; calls: number; output: number; reasoning: number }

/** One model of either period: its sums and share (absent with no output), and the period before's. */
export interface ReasoningRow {
  model: string; calls: number; output: number; reasoning: number; share?: number;
  previousCalls: number; previousOutput: number; previousReasoning: number; previousShare?: number;
}

/** A model whose reasoning share rose sharply, with why. */
export interface ReasoningShift { model: string; share: number; previousShare: number; why: string }

/** The view's `reasoning`. `metered`: a usage event is in the range or the period before. */
export interface FinancialsReasoning { metered: boolean; rows: ReasoningRow[]; shifts: ReasoningShift[]; thresholds: ReasoningShiftThresholds }

/** The reasoning tokens over the output tokens; undefined with no output. */
export const reasoningShareOf = (s: { output: number; reasoning: number }): number | undefined => (s.output > 0 ? Math.min(s.reasoning, s.output) / s.output : undefined);

const pct = (n: number): string => `${Math.round(n * 100)}%`;

export function financialsReasoning(current: readonly ReasoningSums[], previous: readonly ReasoningSums[], t: ReasoningShiftThresholds): FinancialsReasoning {
  const none = { calls: 0, output: 0, reasoning: 0 };
  const now = new Map(current.map((s) => [s.model, s])), before = new Map(previous.map((s) => [s.model, s]));
  const rows = [...new Set([...now.keys(), ...before.keys()])].map((model): ReasoningRow => {
    const c = now.get(model) ?? none, p = before.get(model) ?? none;
    const share = reasoningShareOf(c), previousShare = reasoningShareOf(p);
    return {
      model, calls: c.calls, output: c.output, reasoning: c.reasoning, ...(share !== undefined ? { share } : {}),
      previousCalls: p.calls, previousOutput: p.output, previousReasoning: p.reasoning, ...(previousShare !== undefined ? { previousShare } : {}),
    };
  }).sort((a, b) => b.reasoning - a.reasoning || b.output - a.output || a.model.localeCompare(b.model));
  const shifts = rows.flatMap((r): ReasoningShift[] => {
    const { share, previousShare } = r;
    if (share === undefined || previousShare === undefined || r.output < t.minTokens || r.previousOutput < t.minTokens) return [];
    if (share < t.minShare || share <= previousShare || share < previousShare * t.riseFactor) return [];
    return [{ model: r.model, share, previousShare, why: `Reasoning was ${pct(share)} of the output, against ${pct(previousShare)} in the period before. Look for a model, harness or hopper update between the two periods.` }];
  });
  return { metered: current.length + previous.length > 0, rows, shifts, thresholds: t };
}
