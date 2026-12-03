// The "would have fired" preview (issue #3023, part 5, design.md "Usage alerts"): rules not saved yet, replayed over the
// usage events of the last days, so a person sets thresholds with real numbers before a save. Each rule is replayed with
// the functions the live rule runs — its crossings and `planAlerts`, with the cool-down and the daily cap — against an
// alert state of its own, in memory: nothing is kept, raised or sent. A spike rule is replayed at each whole minute, as
// the spike pass runs; a runaway rule at each model call of a job, as when each call comes in on its own; a budget rule is
// not replayed (its caps and a job's budget start are read at checkpoints, which the events do not hold), nor yet a drift rule
// (it reads the routing policy and the price book as they are now), nor yet a rogue prompt rule (the replay reads only
// each call's tokens and cost). A rule turned
// off is replayed as if it were on. Counts only, never the text of a prompt. Pure.
import { runawayCrossings, RUNAWAY_WINDOW_CALLS, type RunawayAlertRule, type WindowUse } from './usage-alert-runaway.ts';
import { spikeCrossings, type SpikeAlertRule, type SpikeTotals } from './usage-alert-spike.ts';
import type { ReplayCall } from './usage-events.ts';
import { planAlerts, type RuleEvaluation, type UsageAlert, type UsageAlertKind, type UsageAlertRule } from './usage-alerts.ts';

/** The most days a preview replays. */
export const PREVIEW_DAYS_MAX = 30;
/** The most alerts one rule's preview lists: the newest. */
export const PREVIEW_ALERTS_MAX = 100;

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
  const why = rule.kind === 'drift'
    ? 'A drift rule is not previewed yet: it reads the routing policy and the price book as they are now, not as they were on the days before.'
    : rule.kind === 'prompt' ? 'A rogue prompt rule is not previewed yet: the replay reads only the tokens and the cost of each call, not its input, output and cache tokens.'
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

/**
 * A runaway rule replayed at each time a job of its scope made a model call in (`from`, `to`]: the window that ends at
 * that call, read as the checkpoint reads it — the newest RUNAWAY_WINDOW_CALLS calls at or after its start —, its
 * crossings, then the plan. `calls`: by job, then time, then id, from `windowMinutes` before `from` at least.
 */
export function previewRunaway(rule: RunawayAlertRule, calls: readonly ReplayCall[], repoOf: (jobId: string) => string | undefined, range: { from: string; to: string }): RulePreview {
  const from = Date.parse(range.from), to = Date.parse(range.to), span = rule.windowMinutes * MINUTE;
  const steps: { t: number; jobId: string; use: WindowUse }[] = [];
  for (let start = 0; start < calls.length;) {
    const jobId = calls[start]!.jobId;
    let end = start;
    while (end < calls.length && calls[end]!.jobId === jobId) end++;
    const repo = repoOf(jobId);
    if (rule.scope.kind === 'all' || repo === rule.scope.repo) {
      const times = calls.slice(start, end).map((c) => Date.parse(c.at));
      for (let i = start; i < end; i++) {
        const t = times[i - start]!;
        // One step per time: the last call of the job at it.
        if (i + 1 < end && times[i + 1 - start] === t) continue;
        if (!(t > from && t <= to)) continue;
        let lo = i;
        while (lo > start && i - lo + 1 < RUNAWAY_WINDOW_CALLS && times[lo - 1 - start]! >= t - span) lo--;
        const use: WindowUse = { calls: 0, tokens: 0, costUsd: 0, retries: 0, from: new Date(t - span).toISOString(), to: new Date(t).toISOString() };
        for (let k = lo; k <= i; k++) {
          if (!(times[k - start]! > t - span)) continue;
          const c = calls[k]!;
          use.calls += 1; use.tokens += c.tokens; use.costUsd += c.costUsd; use.retries += c.retries;
        }
        steps.push({ t, jobId, use });
      }
    }
    start = end;
  }
  steps.sort((a, b) => a.t - b.t);
  const r = replayer(rule);
  for (const s of steps) r.step(new Date(s.t).toISOString(), runawayCrossings(rule, { job: { id: s.jobId, repo: repoOf(s.jobId) }, use: s.use }));
  return r.result();
}
