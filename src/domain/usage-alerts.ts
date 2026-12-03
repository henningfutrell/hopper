// Usage alerts (issue #3023, design.md "Usage alerts"): rules, kept in the settings record `usageAlerts`, that look at what
// the jobs spend and raise a usage alert when a rule's condition holds. Part 1, the budget alert rule: it notifies at
// shares of a budget (default 50, 80 and 100 percent) before the budget pause or hold fires — one job's budget, the day's,
// and a repository's day (design.md "The token ledger"). One cause alerts once: an alert's key names its rule, budget,
// subject, period and threshold; a higher share takes the place of a lower one (`superseded`); a share under every
// threshold, a cap turned off or a rule turned off clears it; a key cleared within the rule's cool-down is not raised
// again; a rule raises at most its daily cap in a UTC day. Part 2, the runaway job rule (`usage-alert-runaway.ts`): one
// job's use in a short window, with the action notify, park or hold (part 11). Part 3, the spike rule (`usage-alert-spike.ts`): a scope's use
// in a window against the median of the same window on the days before; part 22, per job: one job's tokens per minute against the usual minute. Part 6, the drift rule (`usage-alert-drift.ts`): a
// model the routing policy does not allow, a model with no price, a served model that differs. Part 7, the rogue prompt rule
// (`usage-alert-prompt.ts`): prompt bloat and a context that grows with no compaction, from token counts only. Part 8, quiet
// hours (`usage-alert-quiet.ts`): an alert a rule raises in them is marked `quiet`, and the outbound channels do not send it; part 13 sends it when they end. Counts,
// numbers and model names only, never the text of a prompt. Part 10: the budget rule also looks at the month budgets (the
// month's and a repository's month, issue #3022 part 3; a project's month, issue #3022 part 14). Part 14, the reconciliation rule (`usage-alert-reconcile.ts`): the token ledger's cost of a usage-based
// account's UTC day against the Analytics API's daily report. Part 24, the content rule (`usage-alert-content.ts`): opt-in and
// off by default, a local pattern check of each prompt's text on the usage receiver, in memory; it keeps the prompt's hash only. Pure.
import type { AccountDay, DaySpend, MonthSpend, TokenBudgetSettings, TokenSpend } from './token-budget.ts';
import { runawayRuleProblem, type RunawayAlertRule, type RunawayMetric, type UsageAlertAction } from './usage-alert-runaway.ts';
import { spikeRuleProblem, type SpikeAlertRule } from './usage-alert-spike.ts';
import { driftRuleProblem, type DriftAlertRule, type DriftCheck } from './usage-alert-drift.ts';
import { promptRuleProblem, type PromptAlertRule, type PromptCheck } from './usage-alert-prompt.ts';
import { accountLabel, reconcileRuleProblem, type ReconcileAlertRule } from './usage-alert-reconcile.ts';
import { contentRuleProblem, DEFAULT_ALLOWED_HOSTS, type ContentAlertRule, type ContentCheck } from './usage-alert-content.ts';
import { inQuietHours, quietHoursProblem, type QuietHours } from './usage-alert-quiet.ts';

export const USAGE_ALERT_KINDS = ['budget', 'runaway', 'spike', 'drift', 'prompt', 'reconcile', 'content'] as const;
export type UsageAlertKind = (typeof USAGE_ALERT_KINDS)[number];
export const USAGE_ALERT_SEVERITIES = ['info', 'warning', 'critical'] as const;
export type UsageAlertSeverity = (typeof USAGE_ALERT_SEVERITIES)[number];

/** What a rule looks at: every job, or the jobs of one repository. */
export type UsageAlertScope = { kind: 'all' } | { kind: 'repo'; repo: string };

/** What every usage alert rule has. */
export interface UsageAlertRuleBase {
  id: string;
  on: boolean;
  severity: UsageAlertSeverity;
  scope: UsageAlertScope;
  /** How long after an alert cleared its key is not raised again. */
  cooldownMinutes: number;
  /** The most alerts the rule raises in one UTC day. */
  dailyCap: number;
  /** When an alert of the rule is kept and listed, but not sent to the outbound channels. Absent: never. */
  quietHours?: QuietHours;
}

/** A budget alert rule. `thresholds`: the shares of a budget, in percent (1 to 100), it notifies at. */
export interface BudgetAlertRule extends UsageAlertRuleBase { kind: 'budget'; thresholds: number[] }

/** One usage alert rule: a budget rule, a runaway job rule, a spike rule, a drift rule, a rogue prompt rule, a reconciliation rule or a content rule. */
export type UsageAlertRule = BudgetAlertRule | RunawayAlertRule | SpikeAlertRule | DriftAlertRule | PromptAlertRule | ReconcileAlertRule | ContentAlertRule;

export interface UsageAlertSettings { rules: UsageAlertRule[] }

export const DEFAULT_USAGE_ALERTS: UsageAlertSettings = {
  rules: [
    { id: 'budget', kind: 'budget', on: true, severity: 'warning', scope: { kind: 'all' }, thresholds: [50, 80, 100], cooldownMinutes: 60, dailyCap: 20 },
    { id: 'runaway-calls', kind: 'runaway', on: true, severity: 'warning', scope: { kind: 'all' }, metric: 'calls', limit: 200, windowMinutes: 10, action: 'notify', cooldownMinutes: 60, dailyCap: 20 },
    { id: 'runaway-cost', kind: 'runaway', on: true, severity: 'warning', scope: { kind: 'all' }, metric: 'costUsd', limit: 25, windowMinutes: 10, action: 'notify', cooldownMinutes: 60, dailyCap: 20 },
    { id: 'runaway-repeats', kind: 'runaway', on: true, severity: 'warning', scope: { kind: 'all' }, metric: 'repeats', limit: 10, windowMinutes: 10, action: 'notify', cooldownMinutes: 60, dailyCap: 20 },
    { id: 'runaway-no-push', kind: 'runaway', on: true, severity: 'info', scope: { kind: 'all' }, metric: 'noPush', limit: 150, windowMinutes: 60, action: 'notify', cooldownMinutes: 60, dailyCap: 20 },
    { id: 'spike-tokens', kind: 'spike', on: true, severity: 'warning', scope: { kind: 'all' }, metric: 'tokens', windowMinutes: 60, baselineDays: 14, multiple: 3, minimum: 2_000_000, cooldownMinutes: 60, dailyCap: 20 },
    { id: 'spike-cost', kind: 'spike', on: true, severity: 'warning', scope: { kind: 'all' }, metric: 'costUsd', windowMinutes: 60, baselineDays: 14, multiple: 3, minimum: 10, cooldownMinutes: 60, dailyCap: 20 },
    { id: 'drift-policy', kind: 'drift', on: true, severity: 'warning', scope: { kind: 'all' }, check: 'policy', windowMinutes: 60, cooldownMinutes: 60, dailyCap: 20 },
    { id: 'drift-unpriced', kind: 'drift', on: true, severity: 'info', scope: { kind: 'all' }, check: 'unpriced', windowMinutes: 60, cooldownMinutes: 60, dailyCap: 20 },
    { id: 'drift-served', kind: 'drift', on: true, severity: 'info', scope: { kind: 'all' }, check: 'served', windowMinutes: 60, cooldownMinutes: 60, dailyCap: 20 },
    { id: 'prompt-bloat', kind: 'prompt', on: true, severity: 'info', scope: { kind: 'all' }, check: 'bloat', windowMinutes: 60, limit: 20, minimum: 1_000_000, cooldownMinutes: 60, dailyCap: 20 },
    { id: 'prompt-growth', kind: 'prompt', on: true, severity: 'info', scope: { kind: 'all' }, check: 'growth', windowMinutes: 60, limit: 30, minimum: 300_000, cooldownMinutes: 60, dailyCap: 20 },
    { id: 'prompt-reasoning', kind: 'prompt', on: true, severity: 'info', scope: { kind: 'all' }, check: 'reasoning', windowMinutes: 60, baselineDays: 14, limit: 20, minimum: 50_000, cooldownMinutes: 60, dailyCap: 20 },
    { id: 'prompt-size', kind: 'prompt', on: true, severity: 'info', scope: { kind: 'all' }, check: 'size', windowMinutes: 60, baselineDays: 14, limit: 4, minimum: 400_000, cooldownMinutes: 60, dailyCap: 20 },
    { id: 'prompt-new', kind: 'prompt', on: true, severity: 'info', scope: { kind: 'all' }, check: 'new', windowMinutes: 60, baselineDays: 14, limit: 20, minimum: 10_000, cooldownMinutes: 60, dailyCap: 20 },
    { id: 'prompt-tier', kind: 'prompt', on: true, severity: 'info', scope: { kind: 'all' }, check: 'tier', windowMinutes: 60, limit: 1.5, minimum: 100_000, cooldownMinutes: 60, dailyCap: 20 },
    { id: 'reconcile-cost', kind: 'reconcile', on: true, severity: 'info', scope: { kind: 'all' }, share: 10, minimum: 1, days: 7, direction: 'above', cooldownMinutes: 60, dailyCap: 20 },
    { id: 'spike-job-tokens', kind: 'spike', per: 'job', on: true, severity: 'info', scope: { kind: 'all' }, metric: 'tokens', windowMinutes: 5, baselineDays: 14, multiple: 5, minimum: 1_000_000, cooldownMinutes: 60, dailyCap: 20 },
    { id: 'prompt-repeat', kind: 'prompt', on: true, severity: 'info', scope: { kind: 'all' }, check: 'repeat', windowMinutes: 60, limit: 5, minimum: 10_000, cooldownMinutes: 60, dailyCap: 20 },
    // Part 34: cache-write churn, 3,000,000 tokens written to the cache in 30 minutes.
    { id: 'runaway-cache-writes', kind: 'runaway', on: true, severity: 'info', scope: { kind: 'all' }, metric: 'cacheWrites', limit: 3_000_000, windowMinutes: 30, action: 'notify', cooldownMinutes: 60, dailyCap: 20 },
    // Part 24: the content checks, off: an admin turns one on, and only then does a job export the text of its prompts.
    { id: 'content-secret', kind: 'content', on: false, severity: 'warning', scope: { kind: 'all' }, check: 'secret', cooldownMinutes: 60, dailyCap: 20 },
    { id: 'content-override', kind: 'content', on: false, severity: 'warning', scope: { kind: 'all' }, check: 'override', cooldownMinutes: 60, dailyCap: 20 },
    { id: 'content-url', kind: 'content', on: false, severity: 'info', scope: { kind: 'all' }, check: 'url', allowedHosts: [...DEFAULT_ALLOWED_HOSTS], cooldownMinutes: 60, dailyCap: 20 },
  ],
};

/** The stored record, or the default. */
export const usageAlertsOf = (s: Partial<UsageAlertSettings> | undefined): UsageAlertSettings => (s?.rules ? { rules: s.rules } : DEFAULT_USAGE_ALERTS);

export const MAX_USAGE_ALERT_RULES = 50;

/** What is wrong with a set of rules, or undefined. The fields' types are checked by the route's schema. */
export function usageAlertRulesProblem(s: UsageAlertSettings): string | undefined {
  if (s.rules.length > MAX_USAGE_ALERT_RULES) return `at most ${MAX_USAGE_ALERT_RULES} rules`;
  const seen = new Set<string>();
  for (const r of s.rules) {
    if (!/^[a-z0-9][a-z0-9-]{0,39}$/.test(r.id)) return `rule id ${JSON.stringify(r.id)}: lower-case letters, digits and -, at most 40`;
    if (seen.has(r.id)) return `rule ${r.id} is named twice`;
    seen.add(r.id);
    if (r.quietHours) { const p = quietHoursProblem(r.quietHours); if (p) return `rule ${r.id}: ${p}`; }
    if (r.kind === 'runaway') { const p = runawayRuleProblem(r); if (p) return p; continue; }
    if (r.kind === 'spike') { const p = spikeRuleProblem(r); if (p) return p; continue; }
    if (r.kind === 'drift') { const p = driftRuleProblem(r); if (p) return p; continue; }
    if (r.kind === 'prompt') { const p = promptRuleProblem(r); if (p) return p; continue; }
    if (r.kind === 'reconcile') { const p = reconcileRuleProblem(r); if (p) return p; continue; }
    if (r.kind === 'content') { const p = contentRuleProblem(r); if (p) return p; continue; }
    if (r.thresholds.length === 0 || r.thresholds.some((t) => !Number.isInteger(t) || t < 1 || t > 100)) return `rule ${r.id}: each threshold is a whole percent from 1 to 100, and there is one at least`;
  }
  return undefined;
}

/** The budgets a budget alert rule looks at: the caps of the token budget, and (part 15) a usage source's account day budget. */
export type BudgetName = keyof TokenBudgetSettings | 'accountDayCostUsd';

/** A share of a budget a rule's threshold reached: what an alert of it says. */
export interface UsageAlertFacts {
  rule: string;
  kind: UsageAlertKind;
  severity: UsageAlertSeverity;
  /** A budget rule's: the cap it looked at. */
  budget?: BudgetName;
  /** A runaway or spike rule's: what it counts, in how many minutes; a runaway rule's: what it does. */
  metric?: RunawayMetric;
  windowMinutes?: number;
  action?: UsageAlertAction;
  /** A spike rule's: over how many days before, and their median. */
  baselineDays?: number;
  baseline?: number;
  /** A drift rule's: what it checks, and the model that drifted; a rogue prompt rule's: what it checks; its new check's: the new model or harness; its tier check's: the costlier model, and the cheap model the job is routed to. */
  check?: DriftCheck | PromptCheck | ContentCheck;
  /** A content rule's: the hash of the prompt it matched (`promptHashOf`), never its text. */
  promptHash?: string;
  model?: string;
  harness?: string;
  routedModel?: string;
  /** `job:<id>`, `day` or `month` (every job's, a budget rule's), `project:<name>` (a project's month), `all` (every job's, a spike rule's), `repo:<owner/name>`, or `account:<hash>` (a reconciliation rule's: a short hash of the account). */
  subject: string;
  jobId?: string;
  repo?: string;
  /** The UTC day of a day budget, the UTC month (`YYYY-MM`) of a month budget; empty for a job's. */
  period: string;
  /** A budget rule's share in percent; a runaway rule's limit; a spike rule's multiple; a drift rule's 1 (one call); a rogue prompt rule's limit; a reconciliation rule's share in percent. */
  threshold: number;
  used: number;
  cap: number;
  unit: UsageAlertUnit;
  /** The rule, budget and subject: an alert of one base takes the place of another of it. */
  base: string;
  /** The base, period and threshold: one open alert per key. */
  key: string;
  text: string;
  /** Raised in its rule's quiet hours: the outbound channels do not send it. */
  quiet?: true;
}

/** `ratio`: a rogue prompt rule's fresh input to output; `prompts`: a content rule's prompts. */
export type UsageAlertUnit = 'tokens' | 'USD' | 'calls' | 'retries' | 'ratio' | 'prompts';

/** A raised usage alert, as kept. `cleared`: why it cleared. */
export interface UsageAlert extends UsageAlertFacts {
  id: string;
  raisedAt: string;
  clearedAt?: string;
  cleared?: UsageAlertClearWhy;
  acknowledgedAt?: string;
  acknowledgedBy?: string;
  snoozedUntil?: string;
  /** Part 13: when an alert raised in quiet hours was sent, as the quiet hours ended (`usage_alert.quiet_ended`). */
  quietEndedAt?: string;
}

/** Why an alert cleared: a higher share took its place, the numbers went under every threshold, or its rule is off or gone. */
export type UsageAlertClearWhy = 'superseded' | 'under' | 'off';

/** What a budget alert rule is given: the job a checkpoint read (its spend since a person let it go on, its own caps), the day. */
export interface BudgetAlertInput {
  job?: { id: string; repo?: string | undefined; project?: string | undefined; spend: TokenSpend; caps: TokenBudgetSettings };
  day: DaySpend;
  /** The month's spend (part 10): absent while no month cap is on and no month alert is open, and the month is not looked at. */
  month?: MonthSpend;
  /** The user's caps, for the day and month budgets. */
  caps: TokenBudgetSettings;
  /** Part 15: each usage source's account day budget (issue #2966) and its spend; absent, none is looked at. */
  accounts?: readonly AccountDay[];
}

/** Every base the rule looked at (an open alert of one with no crossing now clears), and the crossings. */
export interface RuleEvaluation { bases: string[]; crossings: UsageAlertFacts[] }

const tokensText = (n: number): string => `${Math.round(n).toLocaleString('en-US')}`;
const usd = (n: number): string => `$${n.toFixed(2)}`;
const amount = (n: number, unit: 'tokens' | 'USD', cap: number): string => (unit === 'USD' ? `${usd(n)} of ${usd(cap)}` : `${tokensText(n)} of ${tokensText(cap)} tokens`);

const PAIRS = {
  job: ['jobTokens', 'jobCostUsd'], day: ['dayTokens', 'dayCostUsd'], repo: ['repoDayTokens', 'repoDayCostUsd'],
  month: ['monthTokens', 'monthCostUsd'], repoMonth: ['repoMonthTokens', 'repoMonthCostUsd'], projectMonth: ['projectMonthTokens', 'projectMonthCostUsd'],
} as const;

/** The shares of the budgets a budget alert rule's thresholds reached: the highest of each budget. */
export function budgetCrossings(rule: BudgetAlertRule, input: BudgetAlertInput): RuleEvaluation {
  const bases: string[] = [], crossings: UsageAlertFacts[] = [];
  const inScope = (repo: string | undefined): boolean => rule.scope.kind === 'all' || repo === rule.scope.repo;
  const look = (budget: BudgetName, subject: string, period: string, spend: TokenSpend | undefined, cap: number, words: (share: string) => string, extra: { jobId?: string; repo?: string }): void => {
    const base = `${rule.id}|${budget}|${subject}`;
    bases.push(base);
    if (!(cap > 0) || !spend) return;
    const unit = budget.endsWith('CostUsd') ? 'USD' as const : 'tokens' as const;
    const used = unit === 'USD' ? Math.round(spend.costUsd * 100) / 100 : spend.tokens;
    const threshold = Math.max(0, ...rule.thresholds.filter((t) => used >= (cap * t) / 100));
    if (threshold === 0) return;
    const which = unit === 'USD' ? 'cost' : 'token';
    crossings.push({
      rule: rule.id, kind: 'budget', severity: rule.severity, budget, subject, ...extra, period, threshold, used, cap, unit, base,
      key: `${base}|${period}|${threshold}`, text: `${words(`${threshold}% of`).replace('<which>', which)}: ${amount(used, unit, cap)}.`,
    });
  };
  const { job, day, month } = input;
  if (job && inScope(job.repo)) {
    const extra = { jobId: job.id, ...(job.repo ? { repo: job.repo } : {}) };
    for (const b of PAIRS.job) look(b, `job:${job.id}`, '', job.spend, job.caps[b], (s) => `The job reached ${s} its <which> budget`, extra);
  }
  if (rule.scope.kind === 'all') {
    for (const b of PAIRS.day) look(b, 'day', day.day, day.total, input.caps[b], (s) => `The jobs reached ${s} the day's <which> budget on ${day.day} (UTC)`, {});
  }
  const repo = job?.repo;
  if (repo !== undefined && inScope(repo)) {
    for (const b of PAIRS.repo) look(b, `repo:${repo}`, day.day, day.repos[repo], input.caps[b], (s) => `The jobs of ${repo} reached ${s} its day's <which> budget on ${day.day} (UTC)`, { repo });
  }
  if (month && rule.scope.kind === 'all') {
    for (const b of PAIRS.month) look(b, 'month', month.month, month.total, input.caps[b], (s) => `The jobs reached ${s} the month's <which> budget in ${month.month} (UTC)`, {});
  }
  if (month && repo !== undefined && inScope(repo)) {
    for (const b of PAIRS.repoMonth) look(b, `repo:${repo}`, month.month, month.repos[repo], input.caps[b], (s) => `The jobs of ${repo} reached ${s} its month's <which> budget in ${month.month} (UTC)`, { repo });
  }
  // Issue #3022 part 14: the job's project's month (a project can span repositories, so a rule of one repository does not look at it).
  const project = job?.project;
  if (month && project !== undefined && rule.scope.kind === 'all') {
    for (const b of PAIRS.projectMonth) look(b, `project:${project}`, month.month, month.projects?.[project], input.caps[b], (s) => `The jobs of the project ${project} reached ${s} its month's <which> budget in ${month.month} (UTC)`, {});
  }
  // Part 15: an account is named by a short hash, never its email; two usage sources of one account alert once, at the highest share.
  const accounts = rule.scope.kind === 'all' ? [...(input.accounts ?? [])].sort((x, y) => y.used / y.cap - x.used / x.cap) : [];
  for (const a of accounts) {
    const label = accountLabel(a.account), subject = `account:${label}`;
    if (bases.includes(`${rule.id}|accountDayCostUsd|${subject}`)) continue;
    look('accountDayCostUsd', subject, a.day, { tokens: 0, costUsd: a.used }, a.cap, (s) => `The jobs of account ${label} reached ${s} its day budget on ${a.day} (UTC)`, {});
  }
  return { bases, crossings };
}

/** What a plan may raise: the time now, when a key last cleared, and how many alerts the rule raised today. */
export interface UsageAlertGate { now: string; lastClearedAt: (key: string) => string | undefined; raisedToday: number }

/** The alerts a rule's evaluation raises and the open ones it clears, given the open alerts of its bases. */
export function planAlerts(rule: UsageAlertRule, e: RuleEvaluation, open: readonly UsageAlert[], gate: UsageAlertGate): { raise: UsageAlertFacts[]; clear: { alert: UsageAlert; why: UsageAlertClearWhy }[] } {
  const bases = new Set(e.bases);
  const mine = open.filter((a) => a.rule === rule.id && bases.has(a.base));
  if (!rule.on) return { raise: [], clear: mine.map((alert) => ({ alert, why: 'off' as const })) };
  const now = new Set(e.crossings.map((c) => c.key));
  const clear = mine.filter((a) => !now.has(a.key)).map((alert) => {
    const higher = e.crossings.some((c) => c.base === alert.base && c.period === alert.period && c.threshold > alert.threshold);
    return { alert, why: higher ? 'superseded' as const : 'under' as const };
  });
  const openKeys = new Set(mine.map((a) => a.key));
  const cool = Date.parse(gate.now) - rule.cooldownMinutes * 60_000;
  let left = rule.dailyCap - gate.raisedToday;
  const quiet = rule.quietHours !== undefined && inQuietHours(rule.quietHours, gate.now);
  const raise = e.crossings.filter((c) => {
    if (openKeys.has(c.key)) return false;
    const last = gate.lastClearedAt(c.key);
    if (last !== undefined && Date.parse(last) > cool) return false;
    if (left <= 0) return false;
    left -= 1;
    return true;
  }).map((c) => (quiet ? { ...c, quiet: true as const } : c));
  return { raise, clear };
}

/** Which alerts a read lists: open and not snoozed (default), snoozed, or all of them, cleared ones too. */
export const USAGE_ALERT_STATES = ['open', 'snoozed', 'all'] as const;
export type UsageAlertState = (typeof USAGE_ALERT_STATES)[number];

/** The kept usage alerts (tenant migration 113). */
export interface UsageAlertRepository {
  /** Keeps a new alert; undefined when one of its key is open already. */
  raise(facts: UsageAlertFacts, id: string, at: string): UsageAlert | undefined;
  /** Clears an open alert. */
  clear(id: string, at: string, why: UsageAlertClearWhy): UsageAlert | undefined;
  get(id: string): UsageAlert | undefined;
  /** The open alerts of these bases, or of every base. */
  open(bases?: readonly string[]): UsageAlert[];
  /** Newest first: open ones not snoozed at `now`, snoozed ones, or all; of one rule or job; at most `limit`. */
  list(q: { state: UsageAlertState; now: string; rule?: string; jobId?: string; limit?: number }): UsageAlert[];
  /** When an alert of this key last cleared. */
  lastClearedAt(key: string): string | undefined;
  /** How many alerts the rule raised at or after `since`. */
  raisedSince(rule: string, since: string): number;
  /** Marks it acknowledged, or snoozed until a time. */
  update(id: string, patch: Pick<UsageAlert, 'acknowledgedAt' | 'acknowledgedBy'> | Pick<UsageAlert, 'snoozedUntil'> | Pick<UsageAlert, 'quietEndedAt'>): UsageAlert | undefined;
}
