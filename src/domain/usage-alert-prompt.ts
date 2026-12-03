// The rogue prompt rule (issue #3023, part 7, design.md "Usage alerts"): a usage alert rule that looks at the model calls of
// one job in a window — the `windowMinutes` that end at the job's last model call, as the runaway rule's — and reads only
// their token counts, never the text of a prompt (the metadata checks; the content checks are a later part, opt-in). Its
// `check`: `bloat`, the window's fresh input (input and cache writes: what the model read that was not cached) is `limit`
// times its output or more, and `minimum` tokens at least (prompt bloat); `growth`, the context of each call (input, cache
// reads and cache writes) grew at each of the job's last calls, `limit` of them in a row with no compaction, to `minimum`
// tokens at least. One alert per job and check; it clears when the window no longer holds it. Part 16: `reasoning`, a
// model's calls in the window used `minimum` reasoning tokens or more, where its calls in the baseline — the
// `baselineDays` before the window, of the jobs of the job's repository (every job's when it has none) — were `limit` at
// least and used none (hidden reasoning, as after a dependency upgrade). One alert per model and job. Pure.
import type { UsageEvent } from './usage-events.ts';
import type { RuleEvaluation, UsageAlertFacts, UsageAlertRuleBase } from './usage-alerts.ts';

export const PROMPT_CHECKS = ['bloat', 'growth', 'reasoning'] as const;
export type PromptCheck = (typeof PROMPT_CHECKS)[number];

/** The most calls in a row a growth limit names: a window is read with at most that many calls. */
export const PROMPT_GROWTH_MAX = 500;

/**
 * A rogue prompt rule: its check over the `windowMinutes` that end at a job's last model call. `limit`: the ratio of fresh
 * input to output (more than 1) for `bloat`, the calls in a row (a whole number, 2 to 500) for `growth`. `minimum`: tokens
 * — the window's fresh input for `bloat`, the last call's context for `growth`, a model's reasoning tokens for `reasoning`
 * — under which the rule does not cross. `reasoning` (part 16): `limit` is the fewest calls of the model in the baseline
 * (a whole number, 2 or more), and `baselineDays` (1 to 90, only on this check) how many days before the window it reads.
 */
export interface PromptAlertRule extends UsageAlertRuleBase { kind: 'prompt'; check: PromptCheck; windowMinutes: number; limit: number; minimum: number; baselineDays?: number }

/** The most days a reasoning rule's baseline reads. */
export const PROMPT_BASELINE_DAYS_MAX = 90;

/** What a problem with a rogue prompt rule is, or undefined. */
export function promptRuleProblem(r: PromptAlertRule): string | undefined {
  if (!Number.isInteger(r.windowMinutes) || r.windowMinutes < 1 || r.windowMinutes > 1440) return `rule ${r.id}: the window is a whole number of minutes from 1 to 1440`;
  if (r.check === 'bloat' && !(r.limit > 1)) return `rule ${r.id}: a bloat limit is a ratio of more than 1`;
  if (r.check === 'growth' && (!Number.isInteger(r.limit) || r.limit < 2 || r.limit > PROMPT_GROWTH_MAX)) return `rule ${r.id}: a growth limit is a whole number of calls from 2 to ${PROMPT_GROWTH_MAX}`;
  if (r.check === 'reasoning') {
    if (!Number.isInteger(r.limit) || r.limit < 2) return `rule ${r.id}: a reasoning limit is a whole number of baseline calls, 2 or more`;
    if (!Number.isInteger(r.baselineDays) || r.baselineDays! < 1 || r.baselineDays! > PROMPT_BASELINE_DAYS_MAX) return `rule ${r.id}: the baseline is a whole number of days from 1 to ${PROMPT_BASELINE_DAYS_MAX}`;
  } else if (r.baselineDays !== undefined) return `rule ${r.id}: only a reasoning check has a baseline`;
  if (!Number.isInteger(r.minimum) || r.minimum < 0) return `rule ${r.id}: the minimum is a whole number of tokens, 0 or more`;
  return undefined;
}

/** What the rule reads of a model call: its counts and when it was; for `reasoning`, its model and reasoning tokens. */
export type PromptCall = Pick<UsageEvent, 'id' | 'input' | 'output' | 'cacheRead' | 'cacheWrite' | 'at' | 'readAt' | 'reasoning'> & { model?: string };

/** A model's calls in a reasoning rule's baseline: how many, and how many of them used reasoning tokens. */
export interface ReasoningBaseline { calls: number; reasoningCalls: number }

/**
 * What a rogue prompt rule is given: the job, and its window's calls. `baseline` (a reasoning rule's): a model's calls in the
 * baseline, undefined when it has none; absent, no model crosses.
 */
export interface PromptInput { job: { id: string; repo?: string | undefined }; calls: readonly PromptCall[]; baseline?: (model: string) => ReasoningBaseline | undefined }

/** The models of the calls that used reasoning tokens, in the order first seen: those whose baseline a reasoning rule reads. */
export const reasoningModels = (calls: readonly PromptCall[]): string[] => [...new Set(calls.filter((c) => c.model && (c.reasoning ?? 0) > 0).map((c) => c.model!))];

const fresh = (c: PromptCall): number => c.input + c.cacheWrite;
const context = (c: PromptCall): number => c.input + c.cacheRead + c.cacheWrite;
const tokens = (n: number): string => Math.round(n).toLocaleString('en-US');
const timeOf = (c: PromptCall): number => Date.parse(c.at ?? c.readAt);

/** The calls in the order they were made: by time, then id. */
const inOrder = (calls: readonly PromptCall[]): PromptCall[] => [...calls].sort((a, b) => timeOf(a) - timeOf(b) || a.id.localeCompare(b.id));

/** How many of the last calls in a row each had a larger context than the one before; 1 for one call, 0 for none. */
export function growthRun(calls: readonly PromptCall[]): number {
  if (calls.length === 0) return 0;
  let n = 1;
  for (let i = calls.length - 1; i > 0 && context(calls[i]!) > context(calls[i - 1]!); i--) n++;
  return n;
}

/** What crossed, or undefined: `used` and the words. */
function crossed(rule: PromptAlertRule, calls: readonly PromptCall[]): { used: number; text: string } | undefined {
  if (rule.check === 'bloat') {
    const input = calls.reduce((s, c) => s + fresh(c), 0), output = calls.reduce((s, c) => s + c.output, 0);
    const ratio = Math.round((input / Math.max(output, 1)) * 10) / 10;
    if (input < rule.minimum || ratio < rule.limit) return undefined;
    return { used: ratio, text: `The job's prompts read ${ratio} times the tokens its answers wrote: ${tokens(input)} fresh input tokens against ${tokens(output)} output tokens in ${rule.windowMinutes} minutes.` };
  }
  const ordered = inOrder(calls), run = growthRun(ordered), last = ordered.at(-1);
  if (!last || run < rule.limit || context(last) < rule.minimum) return undefined;
  return { used: run, text: `The job's context grew at each of its last ${run} model calls with no compaction, to ${tokens(context(last))} tokens, in ${rule.windowMinutes} minutes.` };
}

/** A reasoning rule's crossings: one per model of the window whose reasoning tokens are new against its baseline. */
function reasoningCrossings(rule: PromptAlertRule, input: PromptInput, base: string): UsageAlertFacts[] {
  const { job } = input, days = rule.baselineDays ?? 0, used = new Map<string, number>();
  for (const c of input.calls) if (c.model && (c.reasoning ?? 0) > 0) used.set(c.model, (used.get(c.model) ?? 0) + c.reasoning!);
  return [...used].flatMap(([model, n]): UsageAlertFacts[] => {
    const b = input.baseline?.(model);
    if (n < rule.minimum || !b || b.calls < rule.limit || b.reasoningCalls > 0) return [];
    return [{
      rule: rule.id, kind: 'prompt', severity: rule.severity, check: 'reasoning', model, windowMinutes: rule.windowMinutes, baselineDays: days, baseline: b.calls,
      subject: `job:${job.id}`, jobId: job.id, ...(job.repo ? { repo: job.repo } : {}), period: '', threshold: rule.minimum, used: n, cap: rule.minimum, unit: 'tokens',
      base, key: `${base}|${model}`,
      text: `The job's calls of model ${model} used ${tokens(n)} reasoning tokens in ${rule.windowMinutes} minutes; its ${tokens(b.calls)} calls in the ${days} days before used none.`,
    }];
  });
}

/** The base the rule looks at for a job in its scope, and its crossing: one per job and check (per model for `reasoning`). */
export function promptCrossings(rule: PromptAlertRule, input: PromptInput): RuleEvaluation {
  const { job } = input;
  if (rule.scope.kind === 'repo' && job.repo !== rule.scope.repo) return { bases: [], crossings: [] };
  const base = `${rule.id}|${rule.check}|job:${job.id}`;
  if (rule.check === 'reasoning') return { bases: [base], crossings: reasoningCrossings(rule, input, base) };
  const c = crossed(rule, input.calls);
  if (!c) return { bases: [base], crossings: [] };
  return {
    bases: [base],
    crossings: [{
      rule: rule.id, kind: 'prompt', severity: rule.severity, check: rule.check, windowMinutes: rule.windowMinutes, subject: `job:${job.id}`, jobId: job.id,
      ...(job.repo ? { repo: job.repo } : {}), period: '', threshold: rule.limit, used: c.used, cap: rule.limit, unit: rule.check === 'bloat' ? 'ratio' : 'calls',
      base, key: base, text: c.text,
    }],
  };
}
