// The "would have fired" preview (issue #3023, part 5, design.md "Usage alerts"): rules not saved yet, replayed over the
// usage events of the last days, so a person sets thresholds with real numbers before a save. Each rule is replayed with
// the functions the live rule runs — its crossings and `planAlerts`, with the cool-down and the daily cap — against an
// alert state of its own, in memory: nothing is kept, raised or sent. A spike rule is replayed at each whole minute, as
// the spike pass runs; a runaway rule at each model call of a job, as when each call comes in on its own; a budget rule is
// not replayed (its caps and a job's budget start are read at checkpoints, which the events do not hold). A drift rule (part 28)
// is replayed as a runaway rule is, at each model call, with the routing policy's test of a model as the policy is now (no
// earlier policy is kept) and the price book's test on the day of each call. A rogue prompt rule (part 12) is replayed as a runaway
// rule is, at each model call, with the window's token counts: only its `bloat`, `growth` and `repeat` (part 23) checks, which
// read the window alone, its `tier` check (part 29), with each job's tier — the job's model route, kept on the job, and the
// price book on the day of each call —, and its `reasoning`, `size` and `new` checks (part 30), each with the calls of the
// days before its window from the calls read (`usage-alert-preview-baseline.ts`). A spike rule per job (part 31) is replayed
// as a runaway rule is, at each model call, with the usual minute of the days before its window from the calls read. A rule
// turned off is replayed as if it were on. Counts only, never the text of a prompt. Pure.
import { minuteBaselinesOf, promptBaselinesOf } from './usage-alert-preview-baseline.ts';
import { driftCrossings, type DriftAlertRule, type DriftTests } from './usage-alert-drift.ts';
import { promptCrossings, PROMPT_CHECKS, type PromptAlertRule, type PromptCall, type PromptCheck, type Tier } from './usage-alert-prompt.ts';
import { repeatsOf, runawayCrossings, RUNAWAY_WINDOW_CALLS, type RunawayAlertRule, type WindowUse } from './usage-alert-runaway.ts';
import { jobRateOf, jobSpikeCrossings, spikeCrossings, type SpikeAlertRule, type SpikeTotals } from './usage-alert-spike.ts';
import type { ReplayCall } from './usage-events.ts';
import { planAlerts, type RuleEvaluation, type UsageAlert, type UsageAlertKind, type UsageAlertRule } from './usage-alerts.ts';

/** The most days a preview replays. */
export const PREVIEW_DAYS_MAX = 30;
/** The most alerts one rule's preview lists: the newest. */
export const PREVIEW_ALERTS_MAX = 100;

/** The rogue prompt checks the preview replays: every one (`tier` since part 29; `reasoning`, `size` and `new`, which read a baseline, since part 30). */
export const PREVIEWED_PROMPT_CHECKS: readonly PromptCheck[] = PROMPT_CHECKS;

/** Whether a rule is a rogue prompt rule the preview replays. */
export const previewedPrompt = (r: UsageAlertRule): r is PromptAlertRule => r.kind === 'prompt' && PREVIEWED_PROMPT_CHECKS.includes(r.check);

/** An alert the rule would have raised: when, of what, its numbers and words, and when it would have cleared. */
export type PreviewedAlert = Pick<UsageAlert, 'raisedAt' | 'clearedAt' | 'cleared' | 'subject' | 'jobId' | 'repo' | 'threshold' | 'used' | 'cap' | 'unit' | 'text'>;

/** One rule's preview. `raised`: how many it would have raised; `alerts`: the newest of them. */
export interface RulePreview {
  rule: string;
  kind: UsageAlertKind;
  previewed: boolean;
  /** Why it is not previewed. */
  why?: string;
  raised: number;
  alerts: PreviewedAlert[];
}

/** The preview of a set of rules over (`from`, `to`]. `truncated`: more model calls than one preview reads. */
export interface UsageAlertPreview { from: string; to: string; truncated: boolean; rules: RulePreview[] }

const MINUTE = 60_000, DAY_MINUTES = 1440;

/** The minute a time counts in: an event at `t` is in each window (from, to] whose whole-minute `to` is at or after it. */
export const minuteOf = (t: number): number => Math.ceil(t / MINUTE);

/** A rule's alert state in memory: what `planAlerts` reads, and what the live store would keep. */
function replayer(rule: UsageAlertRule) {
  const on = { ...rule, on: true } as UsageAlertRule;
  const open: UsageAlert[] = [], all: UsageAlert[] = [];
  const lastCleared = new Map<string, string>(), perDay = new Map<string, number>();
  return {
    step(at: string, e: RuleEvaluation): void {
      const day = at.slice(0, 10);
      const plan = planAlerts(on, e, open, { now: at, lastClearedAt: (k) => lastCleared.get(k), raisedToday: perDay.get(day) ?? 0 });
      for (const { alert, why } of plan.clear) {
        open.splice(open.indexOf(alert), 1);
        alert.clearedAt = at;
        alert.cleared = why;
        lastCleared.set(alert.key, at);
      }
      for (const f of plan.raise) {
        const a: UsageAlert = { ...f, id: String(all.length), raisedAt: at };
        open.push(a);
        all.push(a);
        perDay.set(day, (perDay.get(day) ?? 0) + 1);
      }
    },
    result(): RulePreview {
      const alerts = all.slice(-PREVIEW_ALERTS_MAX).reverse().map(({ raisedAt, clearedAt, cleared, subject, jobId, repo, threshold, used, cap, unit, text }) =>
        ({ raisedAt, ...(clearedAt ? { clearedAt, cleared } : {}), subject, ...(jobId ? { jobId } : {}), ...(repo ? { repo } : {}), threshold, used, cap, unit, text }));
      return { rule: rule.id, kind: rule.kind, previewed: true, raised: all.length, alerts };
    },
  };
}

/** A rule the preview does not replay, and why. */
export function notPreviewed(rule: UsageAlertRule): RulePreview {
  const why = rule.kind === 'content' ? 'A content rule is not previewed: the hopper keeps no prompt text to replay.'
    : rule.kind === 'reconcile' ? 'A reconciliation rule is not previewed: it reads whole past days of the Analytics API\'s daily report, not the usage events.'
    : 'A budget rule is not previewed: its caps and each job\'s budget start are read at checkpoints, and the usage events do not hold them.';
  return { rule: rule.id, kind: rule.kind, previewed: false, why, raised: 0, alerts: [] };
}

/**
 * A spike rule replayed at each whole minute in (`from`, `to`], with its scope's totals by minute (`minuteOf`): each step
 * sums the window that ends at that minute and the same window on each day before, as the spike pass does.
 */
export function previewSpike(rule: SpikeAlertRule, totals: ReadonlyMap<number, SpikeTotals>, range: { from: string; to: string }): RulePreview {
  const first = Math.floor(Date.parse(range.from) / MINUTE) + 1, last = Math.floor(Date.parse(range.to) / MINUTE);
  const base = first - rule.baselineDays * DAY_MINUTES - rule.windowMinutes;
  // Prefix sums from `base`: the cost in millionths of a dollar, so the sum of a window does not drift.
  const n = last - base + 2, tok = new Float64Array(n), micro = new Float64Array(n);
  for (let i = 1; i < n; i++) {
    const m = totals.get(base + i - 1);
    tok[i] = tok[i - 1]! + (m?.tokens ?? 0);
    micro[i] = micro[i - 1]! + Math.round((m?.costUsd ?? 0) * 1e6);
  }
  // The minutes after `from` (not in it), up to and with `to`.
  const sum = (from: number, to: number): SpikeTotals => ({ tokens: tok[to - base + 1]! - tok[from - base + 1]!, costUsd: (micro[to - base + 1]! - micro[from - base + 1]!) / 1e6 });
  const r = replayer(rule);
  for (let m = first; m <= last; m++) {
    const windows = Array.from({ length: rule.baselineDays + 1 }, (_, d) => sum(m - d * DAY_MINUTES - rule.windowMinutes, m - d * DAY_MINUTES));
    r.step(new Date(m * MINUTE).toISOString(), spikeCrossings(rule, { totals: windows }));
  }
  return r.result();
}

/** One step of a replay at a model call: its time, its job, and the calls of the job's window that ends at it. */
interface WindowStep { t: number; jobId: string; window: readonly ReplayCall[] }

/**
 * The steps of a per-job window rule, by time: at each time a job of the scope made a model call in (`from`, `to`], the
 * window that ends at that call, read as the checkpoint reads it — the newest RUNAWAY_WINDOW_CALLS calls at or after its
 * start, then those after it. `calls`: by job, then time, then id, from `windowMinutes` before `from` at least.
 */
function windowSteps(rule: RunawayAlertRule | PromptAlertRule | DriftAlertRule | SpikeAlertRule, calls: readonly ReplayCall[], repoOf: (jobId: string) => string | undefined, range: { from: string; to: string }): WindowStep[] {
  const from = Date.parse(range.from), to = Date.parse(range.to), span = rule.windowMinutes * MINUTE;
  const steps: WindowStep[] = [];
  for (let start = 0; start < calls.length;) {
    const jobId = calls[start]!.jobId;
    let end = start;
    while (end < calls.length && calls[end]!.jobId === jobId) end++;
    if (rule.scope.kind === 'all' || repoOf(jobId) === rule.scope.repo) {
      const times = calls.slice(start, end).map((c) => Date.parse(c.at));
      for (let i = start; i < end; i++) {
        const t = times[i - start]!;
        // One step per time: the last call of the job at it.
        if (i + 1 < end && times[i + 1 - start] === t) continue;
        if (!(t > from && t <= to)) continue;
        let lo = i;
        while (lo > start && i - lo + 1 < RUNAWAY_WINDOW_CALLS && times[lo - 1 - start]! >= t - span) lo--;
        steps.push({ t, jobId, window: calls.slice(lo, i + 1).filter((_, k) => times[lo + k - start]! > t - span) });
      }
    }
    start = end;
  }
  return steps.sort((a, b) => a.t - b.t);
}

/**
 * A runaway rule replayed at each time a job of its scope made a model call in (`from`, `to`] (`windowSteps`): the
 * window's sums, its crossings, then the plan.
 */
export function previewRunaway(rule: RunawayAlertRule, calls: readonly ReplayCall[], repoOf: (jobId: string) => string | undefined, range: { from: string; to: string }, pushesOf: (jobId: string) => readonly string[] = () => []): RulePreview {
  const span = rule.windowMinutes * MINUTE, r = replayer(rule);
  for (const s of windowSteps(rule, calls, repoOf, range)) {
    // Part 21: the job's newest push at or before this call (`pushesOf`, oldest first).
    const pushed = Math.max(-Infinity, ...pushesOf(s.jobId).map(Date.parse).filter((p) => p <= s.t));
    const use: WindowUse = { calls: 0, tokens: 0, costUsd: 0, retries: 0, repeats: repeatsOf(s.window.map((c) => c.toolHash)), noPush: 0, from: new Date(s.t - span).toISOString(), to: new Date(s.t).toISOString() };
    for (const c of s.window) { use.calls += 1; use.tokens += c.tokens; use.costUsd += c.costUsd; use.retries += c.retries; if (Date.parse(c.at) > pushed) use.noPush += 1; }
    r.step(new Date(s.t).toISOString(), runawayCrossings(rule, { job: { id: s.jobId, repo: repoOf(s.jobId) }, use }));
  }
  return r.result();
}

/**
 * A rogue prompt rule replayed as a runaway rule is (`windowSteps`): at each model call, the window's token counts, its
 * crossings, then the plan. `promptRulesOn`: the job's routing policy lets rogue prompt rules read its calls; a job whose
 * policy does not is given no calls, as the live rule gives it none. `tierOf` (part 29, a tier rule's): the job's tier for the
 * window's calls, as `tierOf` of the job's model route answers it; absent, nothing crosses. A `reasoning`, `size` or `new` rule
 * (part 30) reads its baseline from `calls`, which hold its `baselineDays` before the range's first window.
 */
export function previewPrompt(rule: PromptAlertRule, calls: readonly ReplayCall[], repoOf: (jobId: string) => string | undefined, promptRulesOn: (jobId: string) => boolean, range: { from: string; to: string }, tierOf?: (jobId: string, window: readonly PromptCall[]) => Tier | undefined): RulePreview {
  const r = replayer(rule), baselinesAt = promptBaselinesOf(rule, calls, repoOf);
  for (const s of windowSteps(rule, calls, repoOf, range)) {
    const window = promptRulesOn(s.jobId) ? s.window.map((c) => ({ ...c, readAt: c.at })) : [];
    const tier = rule.check === 'tier' && window.length > 0 ? tierOf?.(s.jobId, window) : undefined;
    r.step(new Date(s.t).toISOString(), promptCrossings(rule, { job: { id: s.jobId, repo: repoOf(s.jobId) }, calls: window, ...baselinesAt(s.jobId, s.t, window), ...(tier ? { tier } : {}) }));
  }
  return r.result();
}

/**
 * A drift rule replayed as a runaway rule is (`windowSteps`, part 28): at each model call, the models of the window, tested
 * with the job's `testsOf`, then the plan.
 */
export function previewDrift(rule: DriftAlertRule, calls: readonly ReplayCall[], repoOf: (jobId: string) => string | undefined, testsOf: (jobId: string) => DriftTests, range: { from: string; to: string }): RulePreview {
  const r = replayer(rule);
  for (const s of windowSteps(rule, calls, repoOf, range)) {
    const window = s.window.map((c) => ({ model: c.model, ...(c.requestedModel !== undefined ? { requestedModel: c.requestedModel } : {}), at: c.at, readAt: c.at }));
    r.step(new Date(s.t).toISOString(), driftCrossings(rule, { job: { id: s.jobId, repo: repoOf(s.jobId) }, calls: window, ...testsOf(s.jobId) }));
  }
  return r.result();
}

/**
 * Part 31: a spike rule per job replayed as a runaway rule is (`windowSteps`): at each model call, the job's rate a minute in
 * the window, against the usual minute of the days before the window (`minuteBaselinesOf`), from `calls`, which hold its
 * `baselineDays` before the range's first window.
 */
export function previewJobSpike(rule: SpikeAlertRule, calls: readonly ReplayCall[], repoOf: (jobId: string) => string | undefined, range: { from: string; to: string }): RulePreview {
  const r = replayer(rule), usualAt = minuteBaselinesOf(rule, calls, repoOf);
  for (const s of windowSteps(rule, calls, repoOf, range)) {
    const job = { id: s.jobId, repo: repoOf(s.jobId) };
    r.step(new Date(s.t).toISOString(), jobSpikeCrossings(rule, { job, rate: jobRateOf(s.window, rule.windowMinutes), baseline: usualAt(s.jobId, s.t) }));
  }
  return r.result();
}
