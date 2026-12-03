// The `stage` routing strategy's per-turn switch (issue #3020 part 4, design.md "Routing strategies"): a native port of the
// signals NVIDIA Switchyard reads, behind the strategy seam. Before each turn of a job that takes a choice at each turn (a
// print-mode job: the hopper starts every turn), the turn before's **turn signals** — tool errors, a context compaction,
// passing tests, image input — and the turn depth move the job between the **frontier model** and the **efficient model**.
// Image input always goes to the frontier model (a knob); errors in two turns in a row, or many in one, go to the frontier
// model; passing tests come back to the efficient model. A turn the signals leave ambiguous — its frontier score between
// the confidence threshold and its complement — is decided by the sensitivity: `conservative` keeps it on the frontier
// model, `aggressive` on the efficient model, `balanced` on the side the turn before ran on. The efficient model is used
// only while its output price is at most `priceRatio` of the frontier model's (when both prices are known). Pure.
import { z } from 'zod';
import { outputPriceUsd } from './token-usage.ts';
import type { ModelSide } from './routing-strategies.ts';

export const SENSITIVITIES = ['conservative', 'balanced', 'aggressive'] as const;
export type Sensitivity = typeof SENSITIVITIES[number];

/** The stage strategy's knobs, a preference (`prefer.stage`); each left out takes its default. */
export interface StageKnobs {
  sensitivity: Sensitivity;
  /** The frontier score at or above which a turn goes to the frontier model; at or below 1 minus it, to the efficient model. */
  confidence: number;
  /** The most the efficient model's output price may be, as a fraction of the frontier model's. */
  priceRatio: number;
  /** Image input always goes to the frontier model. */
  imageFrontier: boolean;
}
export const STAGE_DEFAULTS: StageKnobs = { sensitivity: 'balanced', confidence: 0.7, priceRatio: 0.5, imageFrontier: true };
export const STAGE_KNOBS = z.strictObject({
  sensitivity: z.enum(SENSITIVITIES).optional(), confidence: z.number().min(0.5).max(1).optional(),
  priceRatio: z.number().min(0).max(1).optional(), imageFrontier: z.boolean().optional(),
});
/** The knobs with their defaults. */
export const stageKnobs = (k: Partial<StageKnobs> | undefined): StageKnobs => ({ ...STAGE_DEFAULTS, ...k });

/** What the turn before showed, as the executor read it from the agent's answer. Counts only: no text. */
export interface TurnSignals {
  /** Tool calls that failed: a command that exited non-zero, a tool result marked an error, a tool call refused. */
  toolErrors: number;
  /** The agent compacted its context. */
  compacted: boolean;
  /** A test run passed, and none failed. */
  testsPassed: boolean;
  /** An image was in the turn's input. */
  image: boolean;
}
export const NO_SIGNALS: TurnSignals = { toolErrors: 0, compacted: false, testsPassed: false, image: false };

/** The signal that decided a turn. */
export const STAGE_SIGNALS = ['image', 'tool-errors', 'repeated-tool-errors', 'compaction', 'turn-depth', 'tests-passed', 'routine', 'ambiguous', 'price'] as const;
export type StageSignal = typeof STAGE_SIGNALS[number];

/** What one turn's choice reads. `turn`: the turn's number in the job (1: its first); `side`: the side the turn before ran on. */
export interface StageState { turn: number; side: ModelSide; errorTurns: number; signals: TurnSignals; knobs: StageKnobs; models: Record<ModelSide, string> }

/** One turn's choice, kept as a `job.turn_routed` event. `errorTurns`: turns in a row with tool errors, this one's signals included. */
export interface StageStep { turn: number; side: ModelSide; model: string; signal: StageSignal; confidence: number; errorTurns: number; why: string }

/** Tool errors in one turn that alone go to the frontier model, by sensitivity. */
const ERROR_LIMIT: Record<Sensitivity, number> = { conservative: 1, balanced: 2, aggressive: 3 };
/** The turn depth past which a turn leans to the frontier model, by sensitivity. */
const DEPTH_LIMIT: Record<Sensitivity, number> = { conservative: 20, balanced: 40, aggressive: 80 };
/** How much a compaction or a deep turn leans to the frontier model: alone, an ambiguous turn at the default threshold. */
const LEAN = 0.6;

const round = (n: number) => Math.round(n * 100) / 100;

/** Whether the efficient model meets the price ratio: undefined when a price is not known, so the ratio cannot be checked. */
export function priceRatioMet(models: Record<ModelSide, string>, ratio: number): boolean | undefined {
  const e = outputPriceUsd(models.efficient), f = outputPriceUsd(models.frontier);
  return e === undefined || f === undefined ? undefined : e <= f * ratio;
}

/** The turn's choice from the turn before's signals. */
export function stageStep(s: StageState): StageStep {
  const { knobs: k, signals: g, models } = s;
  const errorTurns = g.toolErrors > 0 ? s.errorTurns + 1 : 0;
  const step = (side: ModelSide, signal: StageSignal, confidence: number, why: string): StageStep =>
    ({ turn: s.turn, side, model: models[side], signal, confidence: round(confidence), errorTurns, why: `Turn ${s.turn}: ${why}, so ${models[side] || "the agent's default model"}.` });
  if (g.image && k.imageFrontier) return step('frontier', 'image', 1, 'image input always goes to the frontier model');
  if (priceRatioMet(models, k.priceRatio) === false) return step('frontier', 'price', 1, `the efficient model ${models.efficient} costs more than ${k.priceRatio} of the frontier model's output price`);
  const scores: [StageSignal, number][] = [
    [errorTurns >= 2 ? 'repeated-tool-errors' : 'tool-errors', errorTurns >= 2 ? 1 : Math.min(1, g.toolErrors / ERROR_LIMIT[k.sensitivity])],
    ['compaction', g.compacted ? LEAN : 0],
    ['turn-depth', s.turn > DEPTH_LIMIT[k.sensitivity] ? LEAN : 0],
  ];
  const [signal, score] = scores.reduce((a, b) => (b[1] > a[1] ? b : a));
  const said: Record<string, string> = {
    'repeated-tool-errors': `tool errors in ${errorTurns} turns in a row`, 'tool-errors': `${g.toolErrors} tool error${g.toolErrors === 1 ? '' : 's'} in the turn before`,
    compaction: 'the agent compacted its context', 'turn-depth': `the job is past turn ${DEPTH_LIMIT[k.sensitivity]}`,
  };
  if (g.testsPassed && g.toolErrors === 0) return step('efficient', 'tests-passed', 0.9, 'the tests passed in the turn before');
  if (score >= k.confidence) return step('frontier', signal, score, said[signal]!);
  if (score <= 1 - k.confidence) return step('efficient', 'routine', 1 - score, score > 0 ? `a routine turn (${said[signal]}, below the threshold)` : 'a routine turn');
  const side: ModelSide = k.sensitivity === 'conservative' ? 'frontier' : k.sensitivity === 'aggressive' ? 'efficient' : s.side;
  return step(side, 'ambiguous', score, `an ambiguous turn (${said[signal]}), which sensitivity ${k.sensitivity} keeps on the ${side} model`);
}
