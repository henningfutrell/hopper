// The routing savings (issue #3020 part 7, design.md "Routing savings"): for each routed job of a range — one model routing
// (issue #2848) or the routing policy chose the model of — its actual cost next to the counterfactual: the same tokens at
// the frontier model's price. Beside it, the sampled shadow runs compared with what ran, per strategy, and the per-turn
// choices of the `stage` strategy counted by side and signal, a `stage` shadow run's apart (part 9). Every cost is the ledger's list-price equivalent, priced by
// the user's price book. Counts and metadata only. Pure.
import { modelOfAlias } from './financials.ts';
import type { Pricing } from './price-book.ts';
import type { PolicyDecision } from './routing-policy.ts';
import type { ModelRoute } from './model-routing.ts';
import { estimatedCostUsd, sumTokenUse, type TokenLedgerEntry } from './token-usage.ts';

/** The most rows of the routed jobs, the largest saving first. */
export const ROUTING_SAVINGS = { rows: 20 } as const;

/** What the savings need to know of a routed job: its frontier model, its title and repository, and its shadow run. */
export interface RoutedJob {
  frontier: string; title?: string | undefined; repo?: string | undefined;
  shadow?: { strategy: string; model: string; same: boolean; refused?: true | undefined } | undefined;
}
export type RoutedOf = (jobId: string) => RoutedJob | undefined;

/** A per-turn choice as `job.turn_routed` records it; `shadow`: a `stage` shadow run's, not applied (part 9). */
export interface TurnChoice { side: 'efficient' | 'frontier'; signal: string; shadow?: boolean | undefined }
/** Per-turn choices counted by side and signal. */
export interface TurnCounts { efficient: number; frontier: number; signals: Record<string, number> }

/** One routed job: the models it ran on, its cost, and its cost at the frontier model's price (absent: that model has no price). */
export interface SavedJob { jobId: string; title?: string; repo?: string; frontier: string; models: string[]; actualUsd: number; frontierUsd?: number; savingUsd?: number }

/**
 * Shadow runs of one strategy: how many were sampled, how many chose the model that ran, another one, or one the
 * guardrails refused; for those that chose another one, what ran cost and what the shadow's model would have cost for the
 * same tokens (`unpriced`: such runs whose shadow model has no price, out of both sums).
 */
export interface ShadowComparison { strategy: string; runs: number; same: number; differ: number; refused: number; actualUsd: number; wouldUsd: number; unpriced: number }

/**
 * The savings of a range. `jobs`: the routed jobs. `actualUsd`, `frontierUsd`, `savingUsd`: summed over the routed jobs
 * whose frontier model has a price (`unpriced`: the others). A saving below 0 is a job that ran on a costlier model than
 * the frontier one. `savingShare`: the saving over the frontier cost; absent with none.
 */
export interface RoutingSavings {
  jobs: number; actualUsd: number; frontierUsd: number; savingUsd: number; savingShare?: number; unpriced: number;
  rows: SavedJob[]; shadow: ShadowComparison[];
  /** The per-turn choices that ran, and (part 9) those `stage` shadow runs recorded. */
  turns: TurnCounts; shadowTurns: TurnCounts;
}

/**
 * A job's frontier model, as a price list names it: the one the routing policy's decision kept, else its `stage`
 * strategy's, else model routing's strong model (`strong`, the current setting) for a job model routing chose for.
 * Undefined: not a routed job, or the frontier model is the agent's own default ('').
 */
export function frontierModelOf(spec: { routingPolicy?: PolicyDecision | undefined; modelRoute?: ModelRoute | undefined }, strong: string): string | undefined {
  const d = spec.routingPolicy;
  if (!d && !spec.modelRoute) return undefined;
  const model = d?.models?.frontier ?? d?.strategy?.stage?.models.frontier ?? strong;
  return model === '' ? undefined : modelOfAlias(model);
}

const costAt = (model: string, rows: readonly TokenLedgerEntry[], pricing?: Pricing): number | undefined =>
  rows.reduce<number | undefined>((sum, e) => { const c = estimatedCostUsd(model, e, pricing, e.last ?? e.readAt); return sum === undefined || c === undefined ? undefined : sum + c }, 0);

export function routingSavings(entries: readonly TokenLedgerEntry[], routed: RoutedOf, turns: readonly TurnChoice[], pricing?: Pricing): RoutingSavings {
  const byJob = new Map<string, TokenLedgerEntry[]>();
  for (const e of entries) if (routed(e.jobId)) byJob.set(e.jobId, [...(byJob.get(e.jobId) ?? []), e]);
  const out: RoutingSavings = { jobs: byJob.size, actualUsd: 0, frontierUsd: 0, savingUsd: 0, unpriced: 0, rows: [], shadow: [], turns: { efficient: 0, frontier: 0, signals: {} }, shadowTurns: { efficient: 0, frontier: 0, signals: {} } };
  const shadows = new Map<string, ShadowComparison>();
  for (const [jobId, rows] of byJob) {
    const r = routed(jobId)!, actual = sumTokenUse(rows, pricing).costUsd, frontier = costAt(r.frontier, rows, pricing);
    out.rows.push({
      jobId, ...(r.title ? { title: r.title } : {}), ...(r.repo ? { repo: r.repo } : {}), frontier: r.frontier, models: [...new Set(rows.map((e) => e.model))].sort(), actualUsd: actual,
      ...(frontier !== undefined ? { frontierUsd: frontier, savingUsd: frontier - actual } : {}),
    });
    if (frontier === undefined) out.unpriced++;
    else { out.actualUsd += actual; out.frontierUsd += frontier; out.savingUsd += frontier - actual }
    if (!r.shadow) continue;
    const s = shadows.get(r.shadow.strategy) ?? { strategy: r.shadow.strategy, runs: 0, same: 0, differ: 0, refused: 0, actualUsd: 0, wouldUsd: 0, unpriced: 0 };
    s.runs++;
    if (r.shadow.refused) s.refused++;
    else if (r.shadow.same) s.same++;
    else {
      s.differ++;
      const would = costAt(modelOfAlias(r.shadow.model), rows, pricing);
      if (would === undefined) s.unpriced++;
      else { s.actualUsd += actual; s.wouldUsd += would }
    }
    shadows.set(s.strategy, s);
  }
  if (out.frontierUsd > 0) out.savingShare = out.savingUsd / out.frontierUsd;
  out.rows = out.rows.sort((a, b) => (b.savingUsd ?? -Infinity) - (a.savingUsd ?? -Infinity) || b.actualUsd - a.actualUsd || a.jobId.localeCompare(b.jobId)).slice(0, ROUTING_SAVINGS.rows);
  out.shadow = [...shadows.values()].sort((a, b) => a.strategy.localeCompare(b.strategy));
  for (const t of turns) { const n = t.shadow ? out.shadowTurns : out.turns; n[t.side]++; n.signals[t.signal] = (n.signals[t.signal] ?? 0) + 1 }
  return out;
}
