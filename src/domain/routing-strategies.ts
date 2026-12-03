// Routing strategies (issue #3020 part 3, design.md "Routing strategies"): the one seam a routing policy's strategy plugs
// into. A strategy is a pure function from the job's state to the model it starts on — the **frontier model** or the
// **efficient model** — and why; it declares where its choice can be applied (`start`, `resume`, `turn`). Shipped: `fixed`
// (every job on the frontier model, as before model routing), `tiered` (model routing's choice as it is, issue #2848) and
// `escalation` (the efficient model first, the frontier model for the item after a failure). A **shadow run** is another
// strategy's choice, computed and recorded, never applied; it is sampled by a stable hash of the job's key, so the decider
// keeps no randomness. `stage` (part 4) starts on the efficient model and moves each turn between the two models by the
// turn before's signals (`src/domain/routing-stage.ts`), where the job takes a choice at each turn. Pure.
import type { ModelChoice } from './model-routing.ts';

export const STRATEGY_NAMES = ['fixed', 'tiered', 'escalation', 'stage'] as const;
export type StrategyName = typeof STRATEGY_NAMES[number];
/** Where a choice can be applied to a local executor: at the job's start, at a resume or checkpoint, or at each turn. */
export const STRATEGY_POINTS = ['start', 'resume', 'turn'] as const;
export type StrategyPoint = typeof STRATEGY_POINTS[number];
export type ModelSide = 'efficient' | 'frontier';
/** A shadow run's sample rate when a rule names none. */
export const SHADOW_SAMPLE_DEFAULT = 0.1;

/** The item's job before this one, as a strategy reads it. */
export interface EarlierChoice { jobId: string; status: string; side?: ModelSide; escalated?: boolean }

/** What a strategy reads. */
export interface StrategyState {
  /** The model the job would start with before the policy ('' : the agent's own default). */
  asked: string;
  /** The item's own model, when its source names one: it wins over every strategy. */
  itemModel?: string;
  /** Model routing's choice for the job, when it routed it. */
  choice?: ModelChoice;
  /** Model routing escalated the item: the earlier job whose failure did. */
  escalatedBy?: string;
  earlier?: EarlierChoice;
  /** The two models, preferences over model routing's. */
  models: Record<ModelSide, string>;
}

/** A strategy's choice: the side (none: the asked or the item's model), the model, why, and whether the item escalated. */
export interface StrategyPick { side?: ModelSide; model: string; why: string; escalated?: true }

export interface RoutingStrategy {
  name: StrategyName;
  /** Where its choice is applied; a job that offers none of them keeps it as advisory only. */
  needs: readonly StrategyPoint[];
  choose(s: StrategyState): StrategyPick;
}

const named = (m: string) => (m === '' ? "the agent's default model" : `model ${m}`);
const SIDE_OF: Record<ModelChoice, ModelSide> = { cheap: 'efficient', strong: 'frontier' };
const side = (s: StrategyState, to: ModelSide, why: string, escalated = false): StrategyPick =>
  ({ side: to, model: s.models[to], why: `${why} ${named(s.models[to])}.`, ...(escalated ? { escalated: true as const } : {}) });
/** The item's own model wins over every strategy. */
const own = (s: StrategyState): StrategyPick | undefined =>
  (s.itemModel ? { model: s.itemModel, why: `the item names ${named(s.itemModel)}, which wins over the strategy.` } : undefined);

export const STRATEGIES: Record<StrategyName, RoutingStrategy> = {
  fixed: { name: 'fixed', needs: ['start'], choose: (s) => own(s) ?? side(s, 'frontier', 'every job starts on the frontier model,') },
  tiered: {
    name: 'tiered', needs: ['start'],
    choose: (s) => own(s) ?? (s.choice ? side(s, SIDE_OF[s.choice], `model routing chose the ${s.choice} model choice:`) : { model: s.asked, why: `no model choice, so ${named(s.asked)}.` }),
  },
  escalation: {
    name: 'escalation', needs: ['start'],
    choose: (s) => {
      const o = own(s);
      if (o) return o;
      const e = s.earlier;
      if (s.escalatedBy) return side(s, 'frontier', `model routing escalated the item after job ${s.escalatedBy} failed, so`, true);
      if (e?.escalated) return side(s, 'frontier', `the item escalated before job ${e.jobId}, so it stays on`, true);
      if (e && e.status === 'failed' && e.side === 'efficient') return side(s, 'frontier', `the item's job ${e.jobId} failed on the efficient model, so`, true);
      return side(s, 'efficient', 'cheap first: a failure moves the item to the frontier model; this job starts on');
    },
  },
  stage: {
    name: 'stage', needs: ['start', 'resume', 'turn'],
    choose: (s) => own(s) ?? side(s, 'efficient', 'each turn moves between the frontier and efficient models by the signals of the turn before; the first turn runs on'),
  },
};

/** The strategy of that name, or undefined: none ships with it. */
export const strategyNamed = (name: string): RoutingStrategy | undefined => (STRATEGY_NAMES as readonly string[]).includes(name) ? STRATEGIES[name as StrategyName] : undefined;

/** A stable fraction in [0, 1) of a key (FNV-1a, 32 bits). */
function fraction(key: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < key.length; i++) { h ^= key.charCodeAt(i); h = Math.imul(h, 0x01000193) >>> 0; }
  return h / 0x100000000;
}

/** Whether a shadow run is in its sample: the same key is always in or always out. No key (a dry run): in, while the rate is above 0. */
export const shadowSampled = (key: string | undefined, rate: number): boolean => rate > 0 && (rate >= 1 || key === undefined || fraction(key) < rate);
