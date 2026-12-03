// The runaway job rule (issue #3023, part 2, design.md "Usage alerts"): a usage alert rule that looks at one job's usage
// events in a short window — the `windowMinutes` that end at the job's last model call, so a checkpoint that reads late
// still sees the burst — and raises an alert when the window holds the rule's `limit` or more of its metric: tokens, the
// estimated cost, model calls (a job that loops on one tool call makes call after call), retries, or repeats (part 20: the
// most calls of the window that asked for the same tool uses, by their tool hash, `toolHashOf`), or calls with no push
// (part 21: the calls of the window after the job's last git push through the hopper, `pushTimesOf`), or cache writes (part 34:
// the tokens written to the cache, cache-write churn, the `cache_churn` waste signal in a short window). Its action: `notify`,
// `park` (as the budget pause parks a job, never a kill), or `hold` (part 11: while its alert is open and no person
// acknowledged or snoozed it, the waiting jobs of the runaway job's repository do not start). Counts only, never the text
// of a prompt. Pure.
import { PROXY_PUSH_EVENTS } from './kept-work.ts';
import type { DomainEvent } from './types.ts';
import type { UsageEvent } from './usage-events.ts';
import type { RuleEvaluation, UsageAlert, UsageAlertFacts, UsageAlertRuleBase } from './usage-alerts.ts';

export const RUNAWAY_METRICS = ['tokens', 'costUsd', 'calls', 'retries', 'repeats', 'noPush', 'cacheWrites'] as const;
export type RunawayMetric = (typeof RUNAWAY_METRICS)[number];
export const USAGE_ALERT_ACTIONS = ['notify', 'park', 'hold'] as const;
export type UsageAlertAction = (typeof USAGE_ALERT_ACTIONS)[number];

/** A runaway job rule: `limit` of `metric` in `windowMinutes`, and what it does then. */
export interface RunawayAlertRule extends UsageAlertRuleBase {
  kind: 'runaway';
  metric: RunawayMetric;
  /** Tokens, US dollars, calls, retries, repeated calls, calls with no push or tokens written to the cache; a whole number but for the cost. */
  limit: number;
  windowMinutes: number;
  action: UsageAlertAction;
}

/** The most model calls one window is read with: a calls limit is at most this. */
export const RUNAWAY_WINDOW_CALLS = 500;

/** What a problem with a runaway rule is, or undefined. */
export function runawayRuleProblem(r: RunawayAlertRule): string | undefined {
  if (!(r.limit > 0) || (r.metric !== 'costUsd' && !Number.isInteger(r.limit))) return `rule ${r.id}: the limit is more than 0, and a whole number but for a cost`;
  if ((r.metric === 'calls' || r.metric === 'repeats' || r.metric === 'noPush') && r.limit > RUNAWAY_WINDOW_CALLS) return `rule ${r.id}: a ${r.metric} limit is at most ${RUNAWAY_WINDOW_CALLS}`;
  return undefined;
}

/**
 * A job's use in one window: `from` (not in it) to `to`, its last call. `repeats`: `repeatsOf` its calls' tool hashes.
 * `noPush`: its calls after the job's last push (all of them when it did not push). `cacheWrites`: the tokens its calls
 * wrote to the cache (part 34).
 */
export interface WindowUse { calls: number; tokens: number; costUsd: number; retries: number; repeats: number; noPush: number; cacheWrites: number; from: string; to: string }

/** Part 21: the times of a job's git pushes through the hopper, from its proxy events (any order), oldest first. */
export function pushTimesOf(trail: readonly DomainEvent[]): string[] {
  return trail.filter((e) => (PROXY_PUSH_EVENTS as readonly string[]).includes(e.type) && (e.data as { op?: unknown }).op === 'git.push')
    .map((e) => e.at).sort();
}

/** The most calls with one tool hash; a call with none (it used no tool) is no repeat. */
export function repeatsOf(hashes: Iterable<string | undefined>): number {
  const n = new Map<string, number>();
  let most = 0;
  for (const h of hashes) if (h !== undefined) { const c = (n.get(h) ?? 0) + 1; n.set(h, c); most = Math.max(most, c); }
  return most;
}

const timeOf = (e: Pick<UsageEvent, 'at' | 'readAt'>): number => Date.parse(e.at ?? e.readAt);

/** The use of the `minutes` that end at the last of these events; undefined with none. `lastPushAt`: the job's last push. */
export function windowUseOf(events: readonly UsageEvent[], minutes: number, lastPushAt?: string): WindowUse | undefined {
  const times = events.map(timeOf).filter((t) => Number.isFinite(t));
  if (times.length === 0) return undefined;
  const to = Math.max(...times), from = to - minutes * 60_000;
  const pushed = lastPushAt === undefined ? -Infinity : Date.parse(lastPushAt);
  const use = { calls: 0, tokens: 0, costUsd: 0, retries: 0, repeats: 0, noPush: 0, cacheWrites: 0, from: new Date(from).toISOString(), to: new Date(to).toISOString() };
  const hashes: (string | undefined)[] = [];
  for (const e of events) {
    const t = timeOf(e);
    if (!(t > from && t <= to)) continue;
    hashes.push(e.toolHash);
    use.calls += 1;
    use.tokens += e.input + e.output + e.cacheRead + e.cacheWrite;
    use.costUsd += e.costUsd ?? 0;
    use.retries += e.retries ?? 0;
    use.cacheWrites += e.cacheWrite;
    if (t > pushed) use.noPush += 1;
  }
  use.repeats = repeatsOf(hashes);
  return use;
}

const whole = (n: number): string => Math.round(n).toLocaleString('en-US');
const usd = (n: number): string => `$${n.toFixed(2)}`;
const UNITS = { tokens: 'tokens', costUsd: 'USD', calls: 'calls', retries: 'retries', repeats: 'calls', noPush: 'calls', cacheWrites: 'tokens' } as const;

function words(metric: RunawayMetric, used: number, limit: number, minutes: number): string {
  const tail = `in ${minutes} minutes, at the limit of ${metric === 'costUsd' ? usd(limit) : whole(limit)} or over it.`;
  if (metric === 'tokens') return `The job used ${whole(used)} tokens ${tail}`;
  if (metric === 'costUsd') return `The job spent ${usd(used)} ${tail}`;
  if (metric === 'calls') return `The job made ${whole(used)} model calls ${tail}`;
  if (metric === 'repeats') return `The job made the same tool call ${whole(used)} times ${tail}`;
  if (metric === 'noPush') return `The job made ${whole(used)} model calls with no push ${tail}`;
  if (metric === 'cacheWrites') return `The job wrote ${whole(used)} tokens to the cache ${tail}`;
  return `The job retried model calls ${whole(used)} times ${tail}`;
}

/** The base the rule looks at for a job in its scope, and the crossing when its window holds the limit or more. */
export function runawayCrossings(rule: RunawayAlertRule, input: { job: { id: string; repo?: string | undefined }; use: WindowUse | undefined }): RuleEvaluation {
  const { job, use } = input;
  if (rule.scope.kind === 'repo' && job.repo !== rule.scope.repo) return { bases: [], crossings: [] };
  const base = `${rule.id}|${rule.metric}|job:${job.id}`;
  const raw = use?.[rule.metric] ?? 0;
  const used = rule.metric === 'costUsd' ? Math.round(raw * 100) / 100 : raw;
  if (!use || raw < rule.limit) return { bases: [base], crossings: [] };
  const facts: UsageAlertFacts = {
    rule: rule.id, kind: 'runaway', severity: rule.severity, metric: rule.metric, windowMinutes: rule.windowMinutes, action: rule.action,
    subject: `job:${job.id}`, jobId: job.id, ...(job.repo ? { repo: job.repo } : {}), period: '', threshold: rule.limit, used, cap: rule.limit,
    unit: UNITS[rule.metric], base, key: `${base}||${rule.limit}`,
    text: `${words(rule.metric, used, rule.limit, rule.windowMinutes)}${ACTION_WORDS[rule.action](job.repo)}`,
  };
  return { bases: [base], crossings: [facts] };
}

const ACTION_WORDS: Record<UsageAlertAction, (repo: string | undefined) => string> = {
  notify: () => '',
  park: () => ' Its rule parks it.',
  hold: (repo) => ` Its rule holds new work in ${repo ?? 'every repository'}.`,
};

/**
 * Part 11: the waiting jobs the open runaway alerts hold, with why — those of the runaway job's repository, or every one
 * when it has none. Only an alert whose rule is on with the action `hold` now holds, and only while no person acknowledged
 * it and it is not snoozed at `now`.
 */
export function runawayHolds(rules: readonly RunawayAlertRule[], open: readonly UsageAlert[], waiting: readonly { id: string; repo?: string | undefined }[], now: string): { jobId: string; reason: string }[] {
  const holding = open.filter((a) => a.kind === 'runaway' && !a.acknowledgedAt && !(a.snoozedUntil && a.snoozedUntil > now)
    && rules.some((r) => r.id === a.rule && r.on && r.action === 'hold'));
  if (holding.length === 0) return [];
  return waiting.flatMap((j) => {
    const a = holding.find((h) => h.repo === undefined || h.repo === j.repo);
    if (!a) return [];
    const what = a.text.replace(/^The job /, `the job ${a.jobId ?? ''} `).replace(/ Its rule .*$/, '');
    return [{ jobId: j.id, reason: `Held by the usage alert ${a.rule}: ${what} Acknowledge or snooze the alert to let new work start.` }];
  });
}
