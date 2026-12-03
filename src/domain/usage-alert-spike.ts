// The spike rule (issue #3023, part 3, design.md "Usage alerts"): a usage alert rule that sums the tokens or the estimated
// cost of the jobs in its scope in the `windowMinutes` that end now, and compares the sum with the trailing baseline — the
// median of the same window on each of the `baselineDays` before. It raises an alert when the window holds `multiple` times
// the baseline or more, and `minimum` at least, so small numbers do not alert. One cause alerts once: the alert's key names
// no period, so it stays open while the spike lasts and clears when the numbers go back. Part 22, the spike rule per job
// (`per` `job`, the tokens per minute of one job): one job's use a minute in the `windowMinutes` that end at its last model
// call against `multiple` times the usual minute — the median use of a job's minute with use, of the jobs of the job's
// repository (every job's when it has none) in the `baselineDays` before the window — and `minimum` a minute at least. It
// runs at the job's checkpoints, not in the spike pass. Counts only. Pure.
import type { RuleEvaluation, UsageAlertFacts, UsageAlertRuleBase } from './usage-alerts.ts';

export const SPIKE_METRICS = ['tokens', 'costUsd'] as const;
export type SpikeMetric = (typeof SPIKE_METRICS)[number];

/** A spike rule: the window's `metric` against `multiple` times the median of the same window on the days before. */
export interface SpikeAlertRule extends UsageAlertRuleBase {
  kind: 'spike';
  metric: SpikeMetric;
  windowMinutes: number;
  baselineDays: number;
  /** More than 1. */
  multiple: number;
  /** Tokens or US dollars (a minute, per job): a window under it never alerts. */
  minimum: number;
  /** Part 22: `job` looks at one job's rate a minute at its checkpoints; absent, at the sum of the scope's jobs. */
  per?: 'job';
}

/** What a problem with a spike rule is, or undefined. */
export function spikeRuleProblem(r: SpikeAlertRule): string | undefined {
  const [low, high] = r.per === 'job' ? [1, 60] : [5, 1440];
  if (!Number.isInteger(r.windowMinutes) || r.windowMinutes < low || r.windowMinutes > high) return `rule ${r.id}: the window is ${low} to ${high} whole minutes`;
  if (!Number.isInteger(r.baselineDays) || r.baselineDays < 1 || r.baselineDays > 30) return `rule ${r.id}: the baseline is 1 to 30 whole days`;
  if (!(r.multiple > 1)) return `rule ${r.id}: the multiple is more than 1`;
  if (!(r.minimum >= 0)) return `rule ${r.id}: the minimum is 0 or more`;
  return undefined;
}

/** A window: after `from`, up to and with `to`. */
export interface SpikeWindow { from: string; to: string }
export interface SpikeTotals { tokens: number; costUsd: number }

const DAY_MS = 86_400_000;

/** The window that ends `now`, then the same window on each day before, the nearest first. */
export function spikeWindows(now: string, rule: Pick<SpikeAlertRule, 'windowMinutes' | 'baselineDays'>): SpikeWindow[] {
  const to = Date.parse(now);
  return Array.from({ length: rule.baselineDays + 1 }, (_, d) => {
    const end = to - d * DAY_MS;
    return { from: new Date(end - rule.windowMinutes * 60_000).toISOString(), to: new Date(end).toISOString() };
  });
}

/** The median of the numbers; 0 with none. */
export function medianOf(xs: readonly number[]): number {
  if (xs.length === 0) return 0;
  const s = [...xs].sort((a, b) => a - b), mid = Math.floor(s.length / 2);
  return s.length % 2 ? s[mid]! : (s[mid - 1]! + s[mid]!) / 2;
}

const whole = (n: number): string => Math.round(n).toLocaleString('en-US');
const usd = (n: number): string => `$${n.toFixed(2)}`;
const round = (metric: SpikeMetric, n: number): number => (metric === 'costUsd' ? Math.round(n * 100) / 100 : Math.round(n));

function words(rule: SpikeAlertRule, used: number, baseline: number): string {
  const who = rule.scope.kind === 'repo' ? `The jobs of ${rule.scope.repo}` : 'The jobs';
  const what = rule.metric === 'costUsd' ? `spent ${usd(used)}` : `used ${whole(used)} tokens`;
  const days = `the same ${rule.windowMinutes} minutes on the ${rule.baselineDays} days before`;
  if (baseline === 0) return `${who} ${what} in the last ${rule.windowMinutes} minutes; ${days} used none.`;
  const base = rule.metric === 'costUsd' ? usd(baseline) : `${whole(baseline)} tokens`;
  return `${who} ${what} in the last ${rule.windowMinutes} minutes: ${(used / baseline).toFixed(1)} times the median of ${days} (${base}).`;
}

/** The rule's base, and its crossing when the window (`totals[0]`) holds the multiple of the baseline (the rest) and the minimum. */
export function spikeCrossings(rule: SpikeAlertRule, input: { totals: readonly SpikeTotals[] }): RuleEvaluation {
  const subject = rule.scope.kind === 'repo' ? `repo:${rule.scope.repo}` : 'all';
  const base = `${rule.id}|${rule.metric}|${subject}`;
  const [now, ...before] = input.totals;
  if (!now) return { bases: [base], crossings: [] };
  const used = round(rule.metric, now[rule.metric]);
  const baseline = round(rule.metric, medianOf(before.map((t) => t[rule.metric])));
  const bar = round(rule.metric, Math.max(rule.multiple * baseline, rule.minimum));
  if (used < bar || used <= 0) return { bases: [base], crossings: [] };
  const facts: UsageAlertFacts = {
    rule: rule.id, kind: 'spike', severity: rule.severity, metric: rule.metric, windowMinutes: rule.windowMinutes, baselineDays: rule.baselineDays, baseline,
    subject, ...(rule.scope.kind === 'repo' ? { repo: rule.scope.repo } : {}), period: '', threshold: rule.multiple, used, cap: bar,
    unit: rule.metric === 'costUsd' ? 'USD' : 'tokens', base, key: `${base}||${rule.multiple}`, text: words(rule, used, baseline),
  };
  return { bases: [base], crossings: [facts] };
}

/** Part 22: the usual minute, the median use of a job's minute with use; `minutes`, how many such minutes there were. */
export interface MinuteBaseline extends SpikeTotals { minutes: number }

/** Part 22: the job's use a minute, of its calls in a window of `minutes`. */
export function jobRateOf(calls: readonly { input: number; output: number; cacheRead: number; cacheWrite: number; costUsd?: number | undefined }[], minutes: number): SpikeTotals {
  let tokens = 0, costUsd = 0;
  for (const c of calls) { tokens += c.input + c.output + c.cacheRead + c.cacheWrite; costUsd += c.costUsd ?? 0; }
  return { tokens: tokens / minutes, costUsd: costUsd / minutes };
}

function jobWords(rule: SpikeAlertRule, repo: string | undefined, used: number, baseline: number): string {
  const what = rule.metric === 'costUsd' ? `spent ${usd(used)}` : `used ${whole(used)} tokens`;
  const lead = `The job ${what} a minute in its last ${rule.windowMinutes} minutes`, jobs = `the jobs${repo ? ` of ${repo}` : ''} in the ${rule.baselineDays} days before`;
  if (baseline === 0) return `${lead}; ${jobs} used none.`;
  return `${lead}: ${(used / baseline).toFixed(1)} times the median minute of ${jobs} (${rule.metric === 'costUsd' ? usd(baseline) : `${whole(baseline)} tokens`}).`;
}

/** Part 22: the base of a spike rule per job for a job in its scope, and its crossing when the job's rate holds the multiple of the usual minute and the minimum. */
export function jobSpikeCrossings(rule: SpikeAlertRule, input: { job: { id: string; repo?: string | undefined }; rate?: SpikeTotals; baseline?: MinuteBaseline }): RuleEvaluation {
  const { job, rate, baseline: usual } = input;
  if (rule.scope.kind === 'repo' && job.repo !== rule.scope.repo) return { bases: [], crossings: [] };
  const base = `${rule.id}|${rule.metric}|job:${job.id}`;
  if (!rate || !usual) return { bases: [base], crossings: [] };
  const used = round(rule.metric, rate[rule.metric]), baseline = round(rule.metric, usual[rule.metric]);
  const bar = round(rule.metric, Math.max(rule.multiple * baseline, rule.minimum));
  if (used < bar || used <= 0) return { bases: [base], crossings: [] };
  const facts: UsageAlertFacts = {
    rule: rule.id, kind: 'spike', severity: rule.severity, metric: rule.metric, windowMinutes: rule.windowMinutes, baselineDays: rule.baselineDays, baseline,
    subject: `job:${job.id}`, jobId: job.id, ...(job.repo ? { repo: job.repo } : {}), period: '', threshold: rule.multiple, used, cap: bar,
    unit: rule.metric === 'costUsd' ? 'USD' : 'tokens', base, key: `${base}||${rule.multiple}`, text: jobWords(rule, job.repo, used, baseline),
  };
  return { bases: [base], crossings: [facts] };
}
