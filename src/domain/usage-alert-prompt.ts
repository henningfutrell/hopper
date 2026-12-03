// The rogue prompt rule (issue #3023, part 7, design.md "Usage alerts"): a usage alert rule that looks at the model calls of
// one job in a window — the `windowMinutes` that end at the job's last model call, as the runaway rule's — and reads only
// their token counts, never the text of a prompt (the metadata checks; the content checks are a later part, opt-in). Its
// `check`: `bloat`, the window's fresh input (input and cache writes: what the model read that was not cached) is `limit`
// times its output or more, and `minimum` tokens at least (prompt bloat); `growth`, the context of each call (input, cache
// reads and cache writes) grew at each of the job's last calls, `limit` of them in a row with no compaction, to `minimum`
// tokens at least. One alert per job and check; it clears when the window no longer holds it. Part 16: `reasoning`, a
// model's calls in the window used `minimum` reasoning tokens or more, where its calls in the baseline — the
// `baselineDays` before the window, of the jobs of the job's repository (every job's when it has none) — were `limit` at
// least and used none (hidden reasoning, as after a dependency upgrade). One alert per model and job. Part 17: `size`, the
// largest context of a call in the window is `limit` times the usual size or more — the median context of the calls in the
// baseline, of the same jobs and days as `reasoning`'s, PROMPT_SIZE_BASELINE_CALLS of them at least — and `minimum` tokens
// at least (a prompt far above the scope's usual size). One alert per job. Part 18: `new`, a model or harness of the window's
// calls that no call of the same jobs used in the same days before — a baseline of `limit` calls at least —, whose calls in
// the window used `minimum` tokens at least (a sudden new model or harness for a scope). One alert per model or harness and
// job. Part 19: `tier`, a model above the work class's tier — the job's model route chose the cheap model, and a model of
// the window that does not serve it costs `limit` times the cheap model's price per input token or more, for `minimum`
// tokens at least (an expensive model on a simple job). One alert per model and job. Part 23: `repeat`, the most calls of the
// window that were the first to answer one prompt, by their prompt hash (`promptHashOf`, never the text), are `limit` or
// more, and their tokens `minimum` at least (the same prompt sent again and again: a resume or nudge loop). One alert per job. Pure.
import type { ModelRoute } from './model-routing.ts';
import { repeatsOf } from './usage-alert-runaway.ts';
import { serves, type UsageEvent } from './usage-events.ts';
import type { RuleEvaluation, UsageAlertFacts, UsageAlertRuleBase } from './usage-alerts.ts';

export const PROMPT_CHECKS = ['bloat', 'growth', 'reasoning', 'size', 'new', 'tier', 'repeat'] as const;
export type PromptCheck = (typeof PROMPT_CHECKS)[number];

/** The most calls in a row a growth limit names, and the most repeats a repeat limit names: a window is read with at most that many calls. */
export const PROMPT_GROWTH_MAX = 500;

/**
 * A rogue prompt rule: its check over the `windowMinutes` that end at a job's last model call. `limit`: the ratio of fresh
 * input to output (more than 1) for `bloat`, the calls in a row (a whole number, 2 to 500) for `growth`. `minimum`: tokens
 * — the window's fresh input for `bloat`, the last call's context for `growth`, a model's reasoning tokens for `reasoning`
 * — under which the rule does not cross. `reasoning` (part 16): `limit` is the fewest calls of the model in the baseline
 * (a whole number, 2 or more), and `baselineDays` (1 to 90, only on this check and `size`) how many days before the window it
 * reads. `size` (part 17): `limit` is the multiple (more than 1) of the baseline's median context; `minimum` the largest
 * context's tokens. `new` (part 18): `limit` is the fewest calls in the baseline (a whole number, 2 or more); `minimum` the
 * tokens of the new model's or harness's calls in the window. `tier` (part 19): `limit` is the multiple (more than 1) of the
 * cheap model's price per input token; `minimum` the tokens of the costlier model's calls in the window. `repeat` (part 23):
 * `limit` is the calls that answer one prompt (a whole number, 2 to 500); `minimum` their tokens.
 */
export interface PromptAlertRule extends UsageAlertRuleBase { kind: 'prompt'; check: PromptCheck; windowMinutes: number; limit: number; minimum: number; baselineDays?: number }

/** The most days a reasoning or size rule's baseline reads. */
export const PROMPT_BASELINE_DAYS_MAX = 90;

/** What a problem with a rogue prompt rule is, or undefined. */
export function promptRuleProblem(r: PromptAlertRule): string | undefined {
  if (!Number.isInteger(r.windowMinutes) || r.windowMinutes < 1 || r.windowMinutes > 1440) return `rule ${r.id}: the window is a whole number of minutes from 1 to 1440`;
  if ((r.check === 'bloat' || r.check === 'size' || r.check === 'tier') && !(r.limit > 1)) return `rule ${r.id}: a ${r.check} limit is a ratio of more than 1`;
  if ((r.check === 'growth' || r.check === 'repeat') && (!Number.isInteger(r.limit) || r.limit < 2 || r.limit > PROMPT_GROWTH_MAX)) return `rule ${r.id}: a ${r.check} limit is a whole number of calls from 2 to ${PROMPT_GROWTH_MAX}`;
  if ((r.check === 'reasoning' || r.check === 'new') && (!Number.isInteger(r.limit) || r.limit < 2)) return `rule ${r.id}: a ${r.check} limit is a whole number of baseline calls, 2 or more`;
  if (r.check === 'reasoning' || r.check === 'size' || r.check === 'new') {
    if (!Number.isInteger(r.baselineDays) || r.baselineDays! < 1 || r.baselineDays! > PROMPT_BASELINE_DAYS_MAX) return `rule ${r.id}: the baseline is a whole number of days from 1 to ${PROMPT_BASELINE_DAYS_MAX}`;
  } else if (r.baselineDays !== undefined) return `rule ${r.id}: only a reasoning, size or new check has a baseline`;
  if (!Number.isInteger(r.minimum) || r.minimum < 0) return `rule ${r.id}: the minimum is a whole number of tokens, 0 or more`;
  return undefined;
}

/** What the rule reads of a model call: its counts and when it was; for `reasoning`, its model and reasoning tokens; for `new`, its model and harness; for `repeat`, its prompt hash. */
export type PromptCall = Pick<UsageEvent, 'id' | 'input' | 'output' | 'cacheRead' | 'cacheWrite' | 'at' | 'readAt' | 'reasoning' | 'promptHash'> & { model?: string; harness?: string };

/** A model's calls in a reasoning rule's baseline: how many, and how many of them used reasoning tokens. */
export interface ReasoningBaseline { calls: number; reasoningCalls: number }

/** The fewest calls a size rule's baseline holds; with fewer, it has no usual size and does not cross. */
export const PROMPT_SIZE_BASELINE_CALLS = 20;

/** A size rule's baseline: how many calls, and the median of their contexts (input, cache reads and cache writes), in tokens. */
export interface SizeBaseline { calls: number; median: number }

/** A new rule's baseline (part 18): how many calls, and which of the window's models and harnesses they used. */
export interface SeenBaseline { calls: number; models: ReadonlySet<string>; harnesses: ReadonlySet<string> }

/**
 * What a rogue prompt rule is given: the job, and its window's calls. `baseline` (a reasoning rule's): a model's calls in the
 * baseline, undefined when it has none; absent, no model crosses. `usual` (a size rule's): its baseline; absent, it does not cross.
 * `seen` (a new rule's): its baseline; absent, nothing crosses. `tier` (a tier rule's): the job's tier; absent, nothing crosses.
 */
export interface PromptInput { job: { id: string; repo?: string | undefined }; calls: readonly PromptCall[]; baseline?: (model: string) => ReasoningBaseline | undefined; usual?: SizeBaseline; seen?: SeenBaseline; tier?: Tier }

/** The input prices a tier rule reads: a model's price per million input tokens on the day of `at`, and the priced models. */
export interface TierPricing { priceOf: (model: string, at?: string) => number | undefined; models: readonly string[] }

/** A job's tier (part 19): the cheap model its route chose, that model's price per input token, and the prices of the others. */
export interface Tier { model: string; input: number; priceOf: TierPricing['priceOf'] }

const isDefault = (model: string): boolean => model.endsWith(':default');

/**
 * The tier of a job whose route chose the cheap model, or undefined (no route, the strong model, the agent's default model,
 * or no price). Its price: the cheap model's own; else a window call's model that serves it; else the highest price of the
 * priced models that serve it (an alias such as `sonnet` names several), so a cheaper version does not alert.
 */
export function tierOf(route: Pick<ModelRoute, 'choice' | 'model'> | undefined, calls: readonly PromptCall[], pricing: TierPricing): Tier | undefined {
  if (route?.choice !== 'cheap' || !route.model) return undefined;
  const model = route.model, own = pricing.priceOf(model), served = calls.find((c) => c.model && serves(c.model, model));
  const prices = pricing.models.filter((m) => serves(m, model)).map((m) => pricing.priceOf(m)).filter((p): p is number => p !== undefined);
  const input = own ?? (served ? pricing.priceOf(served.model!, served.at ?? served.readAt) : undefined) ?? (prices.length ? Math.max(...prices) : undefined);
  return input === undefined || input <= 0 ? undefined : { model, input, priceOf: pricing.priceOf };
}

/** The models of the calls that used reasoning tokens, in the order first seen: those whose baseline a reasoning rule reads. */
export const reasoningModels = (calls: readonly PromptCall[]): string[] => [...new Set(calls.filter((c) => c.model && (c.reasoning ?? 0) > 0).map((c) => c.model!))];

/** The models and the harnesses of the calls, in the order first seen: those whose baseline a new rule reads. */
export function newcomers(calls: readonly PromptCall[]): { models: string[]; harnesses: string[] } {
  const named = (k: 'model' | 'harness'): string[] => [...new Set(calls.flatMap((c) => (c[k] ? [c[k]] : [])))];
  return { models: named('model'), harnesses: named('harness') };
}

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
  if (rule.check === 'repeat') {
    const most = repeatsOf(calls.map((c) => c.promptHash));
    if (most < rule.limit) return undefined;
    // The tokens of the calls that answer a prompt sent that often: the most of them, when two prompts were.
    const by = new Map<string, number>();
    for (const c of calls) if (c.promptHash) by.set(c.promptHash, (by.get(c.promptHash) ?? 0) + 1);
    const used = Math.max(...[...by].filter(([, k]) => k === most).map(([h]) => calls.filter((c) => c.promptHash === h).reduce((sum, c) => sum + context(c) + c.output, 0)));
    if (used < rule.minimum) return undefined;
    return { used: most, text: `The job was sent the same prompt ${most} times in ${rule.windowMinutes} minutes, and its answers to it used ${tokens(used)} tokens.` };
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

/** A size rule's crossing: the window's largest context against the baseline's median. */
function sizeCrossings(rule: PromptAlertRule, input: PromptInput, base: string): UsageAlertFacts[] {
  const { job, usual } = input, days = rule.baselineDays ?? 0;
  if (!usual || usual.calls < PROMPT_SIZE_BASELINE_CALLS || usual.median <= 0 || input.calls.length === 0) return [];
  const largest = Math.max(...input.calls.map(context)), ratio = Math.round((largest / usual.median) * 10) / 10;
  if (largest < rule.minimum || largest < rule.limit * usual.median) return [];
  return [{
    rule: rule.id, kind: 'prompt', severity: rule.severity, check: 'size', windowMinutes: rule.windowMinutes, baselineDays: days, baseline: usual.median,
    subject: `job:${job.id}`, jobId: job.id, ...(job.repo ? { repo: job.repo } : {}), period: '', threshold: rule.limit, used: ratio, cap: rule.limit, unit: 'ratio',
    base, key: base,
    text: `A prompt of the job read ${tokens(largest)} tokens in ${rule.windowMinutes} minutes: ${ratio} times the median of ${tokens(usual.median)} tokens of ${job.repo ? 'its repository\'s' : 'every job\'s'} calls in the ${days} days before.`,
  }];
}

/** A new rule's crossings: one per harness, then per model, of the window that its baseline never used. */
function newCrossings(rule: PromptAlertRule, input: PromptInput, base: string): UsageAlertFacts[] {
  const { job, seen } = input, days = rule.baselineDays ?? 0;
  if (!seen || seen.calls < rule.limit) return [];
  const used = (k: 'model' | 'harness', name: string): number => input.calls.filter((c) => c[k] === name).reduce((s, c) => s + context(c) + c.output, 0);
  const { models, harnesses } = newcomers(input.calls);
  const named = [...harnesses.filter((h) => !seen.harnesses.has(h)).map((h) => ['harness', h] as const), ...models.filter((m) => !seen.models.has(m)).map((m) => ['model', m] as const)];
  return named.flatMap(([k, name]): UsageAlertFacts[] => {
    const n = used(k, name);
    if (n < rule.minimum) return [];
    return [{
      rule: rule.id, kind: 'prompt', severity: rule.severity, check: 'new', [k]: name, windowMinutes: rule.windowMinutes, baselineDays: days, baseline: seen.calls,
      subject: `job:${job.id}`, jobId: job.id, ...(job.repo ? { repo: job.repo } : {}), period: '', threshold: rule.minimum, used: n, cap: rule.minimum, unit: 'tokens',
      base, key: `${base}|${k}:${name}`,
      text: `The job ran ${k} ${name} for ${tokens(n)} tokens in ${rule.windowMinutes} minutes; the ${tokens(seen.calls)} calls of ${job.repo ? 'its repository\'s jobs' : 'every job'} in the ${days} days before never used it.`,
    }];
  });
}

/** A tier rule's crossings: one per model of the window, not the cheap one, that costs the rule's multiple of it or more. */
function tierCrossings(rule: PromptAlertRule, input: PromptInput, base: string): UsageAlertFacts[] {
  const { job, tier } = input;
  if (!tier) return [];
  const used = new Map<string, { tokens: number; at: string }>();
  for (const c of input.calls) {
    if (!c.model || isDefault(c.model) || serves(c.model, tier.model)) continue;
    const was = used.get(c.model);
    used.set(c.model, { tokens: (was?.tokens ?? 0) + context(c) + c.output, at: was?.at ?? c.at ?? c.readAt });
  }
  return [...used].flatMap(([model, { tokens: n, at }]): UsageAlertFacts[] => {
    const price = tier.priceOf(model, at), ratio = price === undefined ? 0 : Math.round((price / tier.input) * 10) / 10;
    if (n < rule.minimum || ratio < rule.limit) return [];
    return [{
      rule: rule.id, kind: 'prompt', severity: rule.severity, check: 'tier', model, routedModel: tier.model, windowMinutes: rule.windowMinutes,
      subject: `job:${job.id}`, jobId: job.id, ...(job.repo ? { repo: job.repo } : {}), period: '', threshold: rule.limit, used: ratio, cap: rule.limit, unit: 'ratio',
      base, key: `${base}|${model}`,
      text: `The job is routed to the cheap model ${tier.model}, and ran model ${model} for ${tokens(n)} tokens in ${rule.windowMinutes} minutes: ${ratio} times its price per input token.`,
    }];
  });
}

/** The base the rule looks at for a job in its scope, and its crossing: one per job and check (per model for `reasoning` and `tier`, per model or harness for `new`). */
export function promptCrossings(rule: PromptAlertRule, input: PromptInput): RuleEvaluation {
  const { job } = input;
  if (rule.scope.kind === 'repo' && job.repo !== rule.scope.repo) return { bases: [], crossings: [] };
  const base = `${rule.id}|${rule.check}|job:${job.id}`;
  if (rule.check === 'reasoning') return { bases: [base], crossings: reasoningCrossings(rule, input, base) };
  if (rule.check === 'size') return { bases: [base], crossings: sizeCrossings(rule, input, base) };
  if (rule.check === 'new') return { bases: [base], crossings: newCrossings(rule, input, base) };
  if (rule.check === 'tier') return { bases: [base], crossings: tierCrossings(rule, input, base) };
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
