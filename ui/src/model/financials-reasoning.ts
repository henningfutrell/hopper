// The Financials view's reasoning share (issue #3022 part 7, design.md "Financials"): the words of one model's share of its
// output that was reasoning against the period before, and the inputs a hover shows so a person can check it and the
// reasoning shift thresholds. Pure.
import type { ReasoningRow, ReasoningShiftThresholds } from './wire.ts';
import { percent } from './financials.ts';

const count = (n: number): string => n.toLocaleString('en-US');

/** One model's share in a line, against the period before; `shifted`: it is a reasoning shift. */
export function reasoningLine(r: ReasoningRow, shifted: boolean): string {
  const now = r.share === undefined ? 'no output' : `${percent(r.share)} of the output was reasoning`;
  const before = r.previousShare === undefined ? 'no output in the period before' : `against ${percent(r.previousShare)} in the period before`;
  return `${r.model}: ${now}, ${before}${shifted ? ' · rose sharply' : ''}`;
}

/** The inputs of a model's share and the thresholds of a shift, for a hover. */
export function reasoningTitle(r: ReasoningRow, t: ReasoningShiftThresholds): string {
  const calls = (n: number) => `${n} call${n === 1 ? '' : 's'}`;
  return `${calls(r.calls)}: ${count(r.reasoning)} reasoning of ${count(r.output)} output tokens. The period before: ${calls(r.previousCalls)}, ${count(r.previousReasoning)} of ${count(r.previousOutput)}. `
    + `A shift: at least ${t.riseFactor} times the share before, at least ${percent(t.minShare)}, over at least ${count(t.minTokens)} output tokens in each period.`;
}
