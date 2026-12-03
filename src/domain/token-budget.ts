// The token budget (issue #2302, part 3, design.md "The token ledger"): the user's cap on what one job may spend, in tokens
// (every token, as the ledger views count them) or in estimated cost; 0: no cap. A running job whose token ledger reaches
// it is paused — parked, its agent session and work tree kept — and Needs you lists it. A person's pick up lets it go on:
// the cap then counts again from what it had spent then (`budgetFrom`). Part 5, the day budgets: the most the user's jobs
// may spend in one UTC day, in all or per repository; while one is reached, a waiting job it covers is held in admission.
// Issue #3022 part 3, the month budgets: the same for one UTC calendar month. Part 10: a month budget per project, the
// job's usage attribution (issue #3021): a named project, else its repository. Pure.
import { sumTokenUse, type TokenLedgerEntry, type TokenTotals } from './token-usage.ts';
import type { Pricing } from './price-book.ts';
import type { UsageReading, UsageSourceState } from './usage.ts';

export interface TokenBudgetSettings {
  /** The most tokens one job may use (input, output, cache read and cache write); 0: no cap. */
  jobTokens: number;
  /** The most estimated cost one job may use, in US dollars; 0: no cap. */
  jobCostUsd: number;
  /** The most tokens all the user's jobs may use in one UTC day (part 5); 0: no cap. */
  dayTokens: number;
  /** The most estimated cost all the user's jobs may use in one UTC day, in US dollars; 0: no cap. */
  dayCostUsd: number;
  /** The most tokens the jobs of each repository may use in one UTC day; 0: no cap. */
  repoDayTokens: number;
  /** The most estimated cost the jobs of each repository may use in one UTC day, in US dollars; 0: no cap. */
  repoDayCostUsd: number;
  /** The most tokens all the user's jobs may use in one UTC calendar month (issue #3022 part 3); 0: no cap. */
  monthTokens: number;
  /** The most estimated cost all the user's jobs may use in one UTC calendar month, in US dollars; 0: no cap. */
  monthCostUsd: number;
  /** The most tokens the jobs of each repository may use in one UTC calendar month; 0: no cap. */
  repoMonthTokens: number;
  /** The most estimated cost the jobs of each repository may use in one UTC calendar month, in US dollars; 0: no cap. */
  repoMonthCostUsd: number;
  /** The most tokens the jobs of each project (their usage attribution) may use in one UTC calendar month (issue #3022 part 10); 0: no cap. */
  projectMonthTokens: number;
  /** The most estimated cost the jobs of each project may use in one UTC calendar month, in US dollars; 0: no cap. */
  projectMonthCostUsd: number;
}

export const DEFAULT_TOKEN_BUDGET: TokenBudgetSettings = {
  jobTokens: 0, jobCostUsd: 0, dayTokens: 0, dayCostUsd: 0, repoDayTokens: 0, repoDayCostUsd: 0, monthTokens: 0, monthCostUsd: 0, repoMonthTokens: 0, repoMonthCostUsd: 0, projectMonthTokens: 0, projectMonthCostUsd: 0,
};

/** The highest cap a person may set. */
export const MAX_BUDGET_TOKENS = 1e12;
export const MAX_BUDGET_COST_USD = 1e6;

/** What a job spent: every token, and the estimated cost. */
export interface TokenSpend { tokens: number; costUsd: number }

/**
 * A job paused by its token budget: when, what it had spent then, and why. Kept until a person picks it up. `stalled`: a
 * cheap job paused for its waste signals, not its budget (issue #2848 part 3).
 */
export interface JobBudgetPaused extends TokenSpend { at: string; why: string; stalled?: true }

export const spendOf = (t: TokenTotals): TokenSpend => ({ tokens: t.input + t.output + t.cacheRead + t.cacheWrite, costUsd: t.costUsd });

/** The stored setting, or the default; a cap a setting stored before it does not name is off. */
export const tokenBudgetOf = (s: Partial<TokenBudgetSettings> | undefined): TokenBudgetSettings => ({ ...DEFAULT_TOKEN_BUDGET, ...s });

const tokensText = (n: number): string => `${Math.round(n).toLocaleString('en-US')} tokens`;
const usd = (n: number): string => `$${n.toFixed(2)}`;

/** Why the job's spend, counted from `from` (a person let it go on then), reached its budget; undefined: it did not. */
export function budgetReached(spend: TokenSpend, from: TokenSpend | undefined, s: TokenBudgetSettings): string | undefined {
  const since = from ? ' since it was let go on' : '';
  const tokens = spend.tokens - (from?.tokens ?? 0), cost = spend.costUsd - (from?.costUsd ?? 0);
  if (s.jobTokens > 0 && tokens >= s.jobTokens) return `Paused: the job used ${tokensText(tokens)}${since}, its token budget is ${tokensText(s.jobTokens)}.`;
  if (s.jobCostUsd > 0 && cost >= s.jobCostUsd) return `Paused: the job used an estimated ${usd(cost)}${since}, its cost budget is ${usd(s.jobCostUsd)}.`;
  return undefined;
}

/** From this share of a cap, a job is near its budget (issue #2848 part 3): checkpointed each minute, not each ten. */
export const BUDGET_NEAR = 0.8;

/** Whether the job's spend since `from` is at BUDGET_NEAR of a cap or more. */
export function budgetNear(spend: TokenSpend, from: TokenSpend | undefined, s: TokenBudgetSettings): boolean {
  const tokens = spend.tokens - (from?.tokens ?? 0), cost = spend.costUsd - (from?.costUsd ?? 0);
  return (s.jobTokens > 0 && tokens >= s.jobTokens * BUDGET_NEAR) || (s.jobCostUsd > 0 && cost >= s.jobCostUsd * BUDGET_NEAR);
}

/** What the user's jobs spent on one UTC day (`YYYY-MM-DD`): in all, and per repository. */
export interface DaySpend { day: string; total: TokenSpend; repos: Record<string, TokenSpend> }

/** Whether a day cap is on: else no Decision reads the ledger for it. */
export const dayBudgetOn = (s: TokenBudgetSettings): boolean => s.dayTokens > 0 || s.dayCostUsd > 0 || s.repoDayTokens > 0 || s.repoDayCostUsd > 0;

/** The spend of the rows whose session's last counted message is in `period` (a UTC day or month), in all and per repository. */
function periodSpendOf(entries: readonly TokenLedgerEntry[], period: string, repoOf: (jobId: string) => string | undefined, pricing?: Pricing): Omit<DaySpend, 'day'> {
  const mine = entries.filter((e) => (e.last ?? e.readAt).startsWith(period));
  return { total: spendOf(sumTokenUse(mine, pricing)), repos: spendBy(mine, repoOf, pricing) };
}

/** The spend of the rows per the key `keyOf` gives their job; a row with no key counts in none. */
function spendBy(entries: readonly TokenLedgerEntry[], keyOf: (jobId: string) => string | undefined, pricing?: Pricing): Record<string, TokenSpend> {
  const by = new Map<string, TokenLedgerEntry[]>();
  for (const e of entries) {
    const key = keyOf(e.jobId);
    if (key !== undefined) by.set(key, [...(by.get(key) ?? []), e]);
  }
  return Object.fromEntries([...by].map(([k, es]) => [k, spendOf(sumTokenUse(es, pricing))]));
}

/** The day's spend: the rows whose session's last counted message is on `day`, as the ledger's `day` group counts them. */
export const daySpendOf = (entries: readonly TokenLedgerEntry[], day: string, repoOf: (jobId: string) => string | undefined, pricing?: Pricing): DaySpend =>
  ({ day, ...periodSpendOf(entries, day, repoOf, pricing) });

/**
 * What the user's jobs spent in one UTC calendar month (`YYYY-MM`, issue #3022 part 3): in all, and per repository; part 10,
 * per project (absent: no project was read).
 */
export interface MonthSpend { month: string; total: TokenSpend; repos: Record<string, TokenSpend>; projects?: Record<string, TokenSpend> }

/** The month's spend: the rows whose session's last counted message is in `month`; per project only with `projectOf`. */
export function monthSpendOf(entries: readonly TokenLedgerEntry[], month: string, repoOf: (jobId: string) => string | undefined, pricing?: Pricing, projectOf?: (jobId: string) => string | undefined): MonthSpend {
  const spend = periodSpendOf(entries, month, repoOf, pricing);
  if (!projectOf) return { month, ...spend, projects: {} };
  return { month, ...spend, projects: spendBy(entries.filter((e) => (e.last ?? e.readAt).startsWith(month)), projectOf, pricing) };
}

/** Whether a month cap is on: else no Decision reads the month's ledger. */
export const monthBudgetOn = (s: TokenBudgetSettings): boolean =>
  s.monthTokens > 0 || s.monthCostUsd > 0 || s.repoMonthTokens > 0 || s.repoMonthCostUsd > 0 || projectMonthBudgetOn(s);

/** Whether a month cap per project is on (part 10): else no Decision reads the jobs' attribution for it. */
export const projectMonthBudgetOn = (s: TokenBudgetSettings): boolean => s.projectMonthTokens > 0 || s.projectMonthCostUsd > 0;

/** Which cap of a pair the spend reached: its words, or undefined. */
function capReached(spend: TokenSpend | undefined, tokens: number, cost: number): string | undefined {
  if (!spend) return undefined;
  if (tokens > 0 && spend.tokens >= tokens) return `token budget of ${tokensText(tokens)}`;
  if (cost > 0 && spend.costUsd >= cost) return `cost budget of ${usd(cost)}`;
  return undefined;
}

/**
 * Why a waiting job of `repo` is held by a day budget, or undefined: it is not. The day's cap covers every job; the
 * repository's, the jobs of a repository whose own spend reached it. The words do not change with the spend, so a
 * held job is held once, not again at each checkpoint.
 */
export function dayBudgetHold(repo: string | undefined, spend: DaySpend, s: TokenBudgetSettings): string | undefined {
  const until = 'until the next UTC day, or until an admin raises the budget.';
  const day = capReached(spend.total, s.dayTokens, s.dayCostUsd);
  if (day) return `Held by the token budget: the jobs used the day's ${day} on ${spend.day} (UTC). No job starts or goes on ${until}`;
  const own = repo === undefined ? undefined : capReached(spend.repos[repo], s.repoDayTokens, s.repoDayCostUsd);
  if (own) return `Held by the token budget: the jobs of ${repo} used its day's ${own} on ${spend.day} (UTC). No job of ${repo} starts or goes on ${until}`;
  return undefined;
}

/**
 * Why a waiting job of `repo` is held by a month budget, or undefined: as `dayBudgetHold`, for the UTC calendar month.
 * Part 10: then the cap of the job's `project`, when its project's month spend reached it.
 */
export function monthBudgetHold(repo: string | undefined, spend: MonthSpend, s: TokenBudgetSettings, project?: string): string | undefined {
  const until = 'until the next UTC month, or until an admin raises the budget.';
  const month = capReached(spend.total, s.monthTokens, s.monthCostUsd);
  if (month) return `Held by the token budget: the jobs used the month's ${month} in ${spend.month} (UTC). No job starts or goes on ${until}`;
  const own = repo === undefined ? undefined : capReached(spend.repos[repo], s.repoMonthTokens, s.repoMonthCostUsd);
  if (own) return `Held by the token budget: the jobs of ${repo} used its month's ${own} in ${spend.month} (UTC). No job of ${repo} starts or goes on ${until}`;
  const theirs = project === undefined ? undefined : capReached(spend.projects?.[project], s.projectMonthTokens, s.projectMonthCostUsd);
  if (theirs) return `Held by the token budget: the jobs of the project ${project} used its month's ${theirs} in ${spend.month} (UTC). No job of ${project} starts or goes on ${until}`;
  return undefined;
}

const DAY_MS = 86_400_000;

/**
 * The account day budget readings (issue #2966, design.md "Account day budget"): for each usage source with a
 * `dayCostUsd`, what its account's jobs spent on the UTC day of `at` — the ledger's rows of its identity, on any machine;
 * with no identity known, the rows of its machine —, against that cap. A source that read no account yet has none.
 */
export function dayBudgetReadings(sources: readonly UsageSourceOf[], entries: readonly TokenLedgerEntry[], at: string, pricing?: Pricing): UsageReading[] {
  const resetsAt = new Date(Date.parse(`${at.slice(0, 10)}T00:00:00.000Z`) + DAY_MS).toISOString();
  return accountDaysOf(sources, entries, at, pricing).map(({ name, state, machine, used, cap }) => ({
    source: name, machineId: machine, ...(state.executors ? { executors: [...state.executors] } : {}),
    used, limit: cap, unit: 'USD', window: 'day budget', resetsAt, dayBudget: true as const, at,
  }));
}

type UsageSourceOf = { name: string; state: UsageSourceState | undefined };

/** What an account spent on a UTC day against its day budget: `account` is its identity, else `machine:<id>`. */
export interface AccountDay { account: string; day: string; used: number; cap: number }

/** Each account day budget's spend (issue #3023 part 15, the usage alerts): as `dayBudgetReadings` counts it. */
export const accountDays = (sources: readonly UsageSourceOf[], entries: readonly TokenLedgerEntry[], at: string, pricing?: Pricing): AccountDay[] =>
  accountDaysOf(sources, entries, at, pricing).map(({ account, used, cap }) => ({ account, day: at.slice(0, 10), used, cap }));

function accountDaysOf(sources: readonly UsageSourceOf[], entries: readonly TokenLedgerEntry[], at: string, pricing?: Pricing) {
  const day = at.slice(0, 10);
  const today = entries.filter((e) => (e.last ?? e.readAt).slice(0, 10) === day);
  return sources.flatMap(({ name, state }) => {
    const cap = state?.dayCostUsd ?? 0, account = state?.account;
    const machine = account?.detail.machine;
    if (!state || !(cap > 0) || !account || typeof machine !== 'string') return [];
    const mine = today.filter((e) => (account.identity !== undefined ? e.account === account.identity : e.machineId === machine));
    const used = Math.round(sumTokenUse(mine, pricing).costUsd * 100) / 100;
    return [{ name, state, machine, account: account.identity ?? `machine:${machine}`, used, cap }];
  });
}

/** Whether a usage source has an account day budget on: else no read of usage reads the ledger for it. */
export const dayBudgetsOn = (states: readonly (UsageSourceState | undefined)[]): boolean => states.some((s) => (s?.dayCostUsd ?? 0) > 0);
