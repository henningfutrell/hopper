// The model and price drift rule (issue #3023, part 6, design.md "Usage alerts"): a usage alert rule that looks at the
// model calls of one job in a window — the `windowMinutes` that end at the job's last model call, as the runaway rule's —
// and names each model that drifts, by its `check`: `policy`, a model the routing policy does not allow (a guardrail miss:
// neither the model nor the model the job asked for, when it serves that one); `unpriced`, a model with no price in the
// price book on the day of its call; `served`, a model that served a call the job asked another model for. The agent's own
// default (`<harness>:default`, a model the harness did not name) is tested by the policy as the empty model, and is never
// unpriced. One alert per model and job; it clears when the window holds no call of that model. Model names only — each an
// identifier the usage event checked —, never the text of a prompt. Pure.
import type { RuleEvaluation, UsageAlertFacts, UsageAlertRuleBase } from './usage-alerts.ts';
import { serves, type UsageEvent } from './usage-events.ts';

export const DRIFT_CHECKS = ['policy', 'unpriced', 'served'] as const;
export type DriftCheck = (typeof DRIFT_CHECKS)[number];

/** A drift rule: what it checks, over the `windowMinutes` that end at a job's last model call. */
export interface DriftAlertRule extends UsageAlertRuleBase { kind: 'drift'; check: DriftCheck; windowMinutes: number }

/** What a problem with a drift rule is, or undefined. */
export function driftRuleProblem(r: DriftAlertRule): string | undefined {
  return Number.isInteger(r.windowMinutes) && r.windowMinutes >= 1 && r.windowMinutes <= 1440 ? undefined : `rule ${r.id}: the window is a whole number of minutes from 1 to 1440`;
}

/** What the rule reads of a model call. */
export type DriftCall = Pick<UsageEvent, 'model' | 'requestedModel' | 'at' | 'readAt'>;

const timeOf = (c: Pick<DriftCall, 'at' | 'readAt'>): number => Date.parse(c.at ?? c.readAt);

/** The calls of the `minutes` that end at the last of them. */
export function windowCallsOf<T extends Pick<DriftCall, 'at' | 'readAt'>>(calls: readonly T[], minutes: number): T[] {
  const times = calls.map(timeOf).filter((t) => Number.isFinite(t));
  if (times.length === 0) return [];
  const to = Math.max(...times), from = to - minutes * 60_000;
  return calls.filter((c) => { const t = timeOf(c); return t > from && t <= to; });
}

/** What a drift rule is given: the job, its window's calls, the routing policy's test of a model, the price book's. */
export interface DriftInput {
  job: { id: string; repo?: string | undefined };
  calls: readonly DriftCall[];
  /** Whether the routing policy allows a model; '' is the agent's own default. */
  allowed: (model: string) => boolean;
  /** Whether the price book has a price for a model on the day of `at`. */
  priced: (model: string, at: string) => boolean;
}

/** What a drift rule tests a job's models with: the routing policy's test and the price book's. */
export type DriftTests = Pick<DriftInput, 'allowed' | 'priced'>;

const isDefault = (model: string): boolean => model.endsWith(':default');

/** Whether a call drifts by the check. */
function drifts(check: DriftCheck, c: DriftCall, input: DriftInput): boolean {
  const req = c.requestedModel;
  if (check === 'served') return req !== undefined && !serves(c.model, req);
  if (check === 'unpriced') return !isDefault(c.model) && !input.priced(c.model, c.at ?? c.readAt);
  const allowed = (m: string): boolean => input.allowed(isDefault(m) ? '' : m);
  return !allowed(c.model) && !(req !== undefined && serves(c.model, req) && allowed(req));
}

const calls = (n: number): string => `${n} model call${n === 1 ? '' : 's'}`;

function words(check: DriftCheck, model: string, used: number, minutes: number, requested: string | undefined): string {
  const tail = `${calls(used)} in ${minutes} minutes.`;
  if (check === 'policy') return `The job ran model ${model}, which its routing policy does not allow: ${tail}`;
  if (check === 'unpriced') return `The job ran model ${model}, which has no price in the price book: ${tail}`;
  return `The job asked for model ${requested ?? ''}, and model ${model} served ${tail}`;
}

/** The base the rule looks at for a job in its scope, and one crossing per model of the window that drifts. */
export function driftCrossings(rule: DriftAlertRule, input: DriftInput): RuleEvaluation {
  const { job } = input;
  if (rule.scope.kind === 'repo' && job.repo !== rule.scope.repo) return { bases: [], crossings: [] };
  const base = `${rule.id}|${rule.check}|job:${job.id}`;
  const byModel = new Map<string, { used: number; requested?: string | undefined }>();
  for (const c of input.calls) {
    if (!drifts(rule.check, c, input)) continue;
    const was = byModel.get(c.model);
    byModel.set(c.model, { used: (was?.used ?? 0) + 1, requested: was?.requested ?? c.requestedModel });
  }
  const crossings = [...byModel].map(([model, { used, requested }]): UsageAlertFacts => ({
    rule: rule.id, kind: 'drift', severity: rule.severity, check: rule.check, model, windowMinutes: rule.windowMinutes,
    subject: `job:${job.id}`, jobId: job.id, ...(job.repo ? { repo: job.repo } : {}), period: '', threshold: 1, used, cap: 1, unit: 'calls',
    base, key: `${base}|${model}`, text: words(rule.check, model, used, rule.windowMinutes, requested),
  }));
  return { bases: [base], crossings };
}
