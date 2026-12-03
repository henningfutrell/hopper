// The baselines of the rogue prompt checks in the "would have fired" preview (issue #3023, part 30, design.md "Usage
// alerts"): `reasoning`, `size` and `new` read the calls of the `baselineDays` before a job's window — of the jobs of the
// job's repository, every job's when it has none —, as the live rule reads them from the store (engine
// `usage-alert-reasoning.ts`), here from the calls the preview read. The steps of a replay come in time order, so each
// group of jobs keeps a range that only moves forward: a call goes in when the range reaches it and out when it passes
// it, and each step reads its counts with no new scan. Part 31: the spike rule per job's usual minute (`minuteBaselinesOf`)
// the same way — the median use of a job's minute with use, as the store's `minuteBaseline` takes it. Counts only, never the
// text of a prompt. Pure.
import type { MinuteBaseline, SpikeAlertRule } from './usage-alert-spike.ts';
import type { PromptAlertRule, PromptCall, PromptInput, ReasoningBaseline } from './usage-alert-prompt.ts';
import type { ReplayCall } from './usage-events.ts';

const MINUTE = 60_000, DAY = 86_400_000;

/** The baselines a rogue prompt rule is given at one step: those of its check. */
export type PromptBaselines = Pick<PromptInput, 'baseline' | 'usual' | 'seen'>;

/** The median of values in order, as `percentile_cont(0.5)` takes it: the mean of the two middle values of an even count; 0 with none. */
export function medianOf(sorted: readonly number[]): number {
  if (sorted.length === 0) return 0;
  const mid = (sorted.length - 1) / 2;
  return (sorted[Math.floor(mid)]! + sorted[Math.ceil(mid)]!) / 2;
}

const context = (c: ReplayCall): number => c.input + c.cacheRead + c.cacheWrite;

/** The first index of `xs` (in order) whose value is `v` or more. */
function lowerBound(xs: readonly number[], v: number): number {
  let lo = 0, hi = xs.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (xs[mid]! < v) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

const bump = (m: Map<string, number>, k: string | undefined, by: number): void => {
  if (k === undefined) return;
  const v = (m.get(k) ?? 0) + by;
  if (v === 0) m.delete(k);
  else m.set(k, v);
};

/** The calls of one group of jobs, by time, and a range over them that only moves forward. */
function slider(check: PromptAlertRule['check'], calls: readonly ReplayCall[]) {
  const times = calls.map((c) => Date.parse(c.at));
  const models = new Map<string, ReasoningBaseline>(), seenModels = new Map<string, number>(), harnesses = new Map<string, number>(), contexts: number[] = [];
  let lo = 0, hi = 0, count = 0;
  const step = (c: ReplayCall, by: 1 | -1): void => {
    count += by;
    if (check === 'reasoning') {
      const b = models.get(c.model) ?? { calls: 0, reasoningCalls: 0 };
      b.calls += by;
      if ((c.reasoning ?? 0) > 0) b.reasoningCalls += by;
      if (b.calls === 0) models.delete(c.model);
      else models.set(c.model, b);
    } else if (check === 'new') {
      bump(seenModels, c.model, by);
      bump(harnesses, c.harness, by);
    } else if (by > 0) contexts.splice(lowerBound(contexts, context(c)), 0, context(c));
    else contexts.splice(lowerBound(contexts, context(c)), 1);
  };
  return (since: number, until: number): PromptBaselines => {
    for (; hi < calls.length && times[hi]! < until; hi++) step(calls[hi]!, 1);
    for (; lo < hi && times[lo]! < since; lo++) step(calls[lo]!, -1);
    if (check === 'reasoning') {
      const now = new Map([...models].map(([m, b]) => [m, { ...b }]));
      return { baseline: (model) => now.get(model) };
    }
    if (check === 'new') return { seen: { calls: count, models: new Set(seenModels.keys()), harnesses: new Set(harnesses.keys()) } };
    return { usual: { calls: count, median: medianOf(contexts) } };
  };
}

/** The calls of each group of jobs — of the job's repository, every job's when it has none — by time, made into a slider once. */
function grouped<T>(calls: readonly ReplayCall[], repoOf: (jobId: string) => string | undefined, make: (own: readonly ReplayCall[]) => T): (jobId: string) => T {
  const groups = new Map<string | undefined, T>();
  return (jobId) => {
    const repo = repoOf(jobId);
    if (!groups.has(repo)) {
      const own = (repo === undefined ? [...calls] : calls.filter((c) => repoOf(c.jobId) === repo)).sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
      groups.set(repo, make(own));
    }
    return groups.get(repo)!;
  };
}

/**
 * The baselines of a `reasoning`, `size` or `new` rule at each step of its replay: `at(jobId, t, window)` for the window of
 * the job's calls that ends at `t`, with the baseline [`t` less the window less `baselineDays`, `t` less the window). Steps
 * must come in time order. `calls`: every call the preview read, of every job. An empty window reads nothing, as the live
 * rule's does; another check reads nothing.
 */
export function promptBaselinesOf(rule: PromptAlertRule, calls: readonly ReplayCall[], repoOf: (jobId: string) => string | undefined): (jobId: string, t: number, window: readonly PromptCall[]) => PromptBaselines {
  const check = rule.check, group = grouped(calls, repoOf, (own) => slider(check, own));
  const span = rule.windowMinutes * MINUTE, days = (rule.baselineDays ?? 0) * DAY;
  return (jobId, t, window) => {
    if (window.length === 0 || (check !== 'reasoning' && check !== 'size' && check !== 'new')) return {};
    return group(jobId)(t - span - days, t - span);
  };
}

/** The minutes with use of one group of jobs — a sum per job and minute (`floor` of its time in minutes) —, over a range that only moves forward. */
function minuteSlider(calls: readonly ReplayCall[]) {
  const times = calls.map((c) => Date.parse(c.at));
  // Each minute's calls in the range, oldest first, and the sums of the minutes in order.
  const minutes = new Map<string, ReplayCall[]>(), tokens: number[] = [], costs: number[] = [];
  const sums = (cs: readonly ReplayCall[]): [number, number] => {
    let t = 0, usd = 0;
    for (const c of cs) { t += c.input + c.output + c.cacheRead + c.cacheWrite; usd += c.costUsd; }
    return [t, usd];
  };
  const change = (i: number, add: boolean): void => {
    const c = calls[i]!, key = `${c.jobId}|${Math.floor(times[i]! / MINUTE)}`, cs = minutes.get(key) ?? [];
    if (cs.length > 0) {
      const [t, usd] = sums(cs);
      tokens.splice(lowerBound(tokens, t), 1);
      costs.splice(lowerBound(costs, usd), 1);
    }
    if (add) cs.push(c);
    else cs.shift();
    if (cs.length === 0) { minutes.delete(key); return; }
    minutes.set(key, cs);
    const [t, usd] = sums(cs);
    tokens.splice(lowerBound(tokens, t), 0, t);
    costs.splice(lowerBound(costs, usd), 0, usd);
  };
  let lo = 0, hi = 0;
  return (since: number, until: number): MinuteBaseline => {
    for (; hi < calls.length && times[hi]! < until; hi++) change(hi, true);
    for (; lo < hi && times[lo]! < since; lo++) change(lo, false);
    return { minutes: minutes.size, tokens: medianOf(tokens), costUsd: medianOf(costs) };
  };
}

/**
 * Part 31: the usual minute of a spike rule per job at each step of its replay: `at(jobId, t)` for the window of the job's
 * calls that ends at `t`, with the baseline [`t` less the window less `baselineDays`, `t` less the window). Steps must come in
 * time order. `calls`: every call the preview read, of every job.
 */
export function minuteBaselinesOf(rule: SpikeAlertRule, calls: readonly ReplayCall[], repoOf: (jobId: string) => string | undefined): (jobId: string, t: number) => MinuteBaseline {
  const group = grouped(calls, repoOf, minuteSlider), span = rule.windowMinutes * MINUTE, days = rule.baselineDays * DAY;
  return (jobId, t) => group(jobId)(t - span - days, t - span);
}
