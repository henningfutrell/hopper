// The token budget (issue #2302, part 3, design.md "The token ledger"): the user's cap on what one job may spend, in tokens
// (every token, as the ledger views count them); 0: no cap. A running job whose token ledger reaches it is paused —
// parked, its agent session and work tree kept — and Needs you lists it. A person's pick up lets it go on: the cap then
// counts again from what it had spent then (`budgetFrom`). Part 5, the day budgets: the most tokens the user's jobs may
// spend in one UTC day, in all or per repository; while one is reached, a waiting job it covers is held in admission.
// Issue #3022 part 3, the month budgets: the same for one UTC calendar month. Part 10: a month budget per project, the
// job's usage attribution (issue #3021): a named project, else its repository. Pure.
import { allTokens, sumTokenUse, type TokenLedgerEntry, type TokenTotals } from './token-usage.ts';

export interface TokenBudgetSettings {
  /** The most tokens one job may use (input, output, cache read and cache write); 0: no cap. */
  jobTokens: number;
  /** The most tokens all the user's jobs may use in one UTC day (part 5); 0: no cap. */
  dayTokens: number;
  /** The most tokens the jobs of each repository may use in one UTC day; 0: no cap. */
  repoDayTokens: number;
  /** The most tokens all the user's jobs may use in one UTC calendar month (issue #3022 part 3); 0: no cap. */
  monthTokens: number;
  /** The most tokens the jobs of each repository may use in one UTC calendar month; 0: no cap. */
  repoMonthTokens: number;
  /** The most tokens the jobs of each project (their usage attribution) may use in one UTC calendar month (issue #3022 part 10); 0: no cap. */
  projectMonthTokens: number;
}

export const DEFAULT_TOKEN_BUDGET: TokenBudgetSettings = { jobTokens: 0, dayTokens: 0, repoDayTokens: 0, monthTokens: 0, repoMonthTokens: 0, projectMonthTokens: 0 };

/** Every cap of the token budget, in the order the views list them. */
export const TOKEN_BUDGET_KEYS = Object.keys(DEFAULT_TOKEN_BUDGET) as (keyof TokenBudgetSettings)[];

/** The highest cap a person may set. */
export const MAX_BUDGET_TOKENS = 1e12;

/** What a job spent: every token. */
export interface TokenSpend { tokens: number }

/**
 * A job paused by its token budget: when, what it had spent then, and why. Kept until a person picks it up. `stalled`: a
 * cheap job paused for its waste signals, not its budget (issue #2848 part 3).
 */
export interface JobBudgetPaused extends TokenSpend { at: string; why: string; stalled?: true }

export const spendOf = (t: TokenTotals): TokenSpend => ({ tokens: allTokens(t) });

/** The stored setting, or the default; a cap a setting stored before it does not name is off, and a field it no longer has is left out. */
export const tokenBudgetOf = (s: Partial<TokenBudgetSettings> | undefined): TokenBudgetSettings =>
  Object.fromEntries(TOKEN_BUDGET_KEYS.map((k) => [k, typeof s?.[k] === 'number' ? s[k] : DEFAULT_TOKEN_BUDGET[k]])) as unknown as TokenBudgetSettings;

const tokensText = (n: number): string => `${Math.round(n).toLocaleString('en-US')} tokens`;

/** Why the job's spend, counted from `from` (a person let it go on then), reached its budget; undefined: it did not. */
export function budgetReached(spend: TokenSpend, from: TokenSpend | undefined, s: TokenBudgetSettings): string | undefined {
  const since = from ? ' since it was let go on' : '';
  const tokens = spend.tokens - (from?.tokens ?? 0);
  if (s.jobTokens > 0 && tokens >= s.jobTokens) return `Paused: the job used ${tokensText(tokens)}${since}, its token budget is ${tokensText(s.jobTokens)}.`;
  return undefined;
}

/** From this share of a cap, a job is near its budget (issue #2848 part 3): checkpointed each minute, not each ten. */
export const BUDGET_NEAR = 0.8;

/** Whether the job's spend since `from` is at BUDGET_NEAR of its cap or more. */
export const budgetNear = (spend: TokenSpend, from: TokenSpend | undefined, s: TokenBudgetSettings): boolean =>
  s.jobTokens > 0 && spend.tokens - (from?.tokens ?? 0) >= s.jobTokens * BUDGET_NEAR;

/** What the user's jobs spent on one UTC day (`YYYY-MM-DD`): in all, and per repository. */
export interface DaySpend { day: string; total: TokenSpend; repos: Record<string, TokenSpend> }

/** Whether a day cap is on: else no Decision reads the ledger for it. */
export const dayBudgetOn = (s: TokenBudgetSettings): boolean => s.dayTokens > 0 || s.repoDayTokens > 0;

/** The spend of the rows whose session's last counted message is in `period` (a UTC day or month), in all and per repository. */
function periodSpendOf(entries: readonly TokenLedgerEntry[], period: string, repoOf: (jobId: string) => string | undefined): Omit<DaySpend, 'day'> {
  const mine = entries.filter((e) => (e.last ?? e.readAt).startsWith(period));
  return { total: spendOf(sumTokenUse(mine)), repos: spendBy(mine, repoOf) };
}

/** The spend of the rows per the key `keyOf` gives their job; a row with no key counts in none. */
function spendBy(entries: readonly TokenLedgerEntry[], keyOf: (jobId: string) => string | undefined): Record<string, TokenSpend> {
  const by = new Map<string, TokenLedgerEntry[]>();
  for (const e of entries) {
    const key = keyOf(e.jobId);
    if (key !== undefined) by.set(key, [...(by.get(key) ?? []), e]);
  }
  return Object.fromEntries([...by].map(([k, es]) => [k, spendOf(sumTokenUse(es))]));
}

/** The day's spend: the rows whose session's last counted message is on `day`, as the ledger's `day` group counts them. */
export const daySpendOf = (entries: readonly TokenLedgerEntry[], day: string, repoOf: (jobId: string) => string | undefined): DaySpend =>
  ({ day, ...periodSpendOf(entries, day, repoOf) });

/**
 * What the user's jobs spent in one UTC calendar month (`YYYY-MM`, issue #3022 part 3): in all, and per repository; part 10,
 * per project (absent: no project was read).
 */
export interface MonthSpend { month: string; total: TokenSpend; repos: Record<string, TokenSpend>; projects?: Record<string, TokenSpend> }

/** The month's spend: the rows whose session's last counted message is in `month`; per project only with `projectOf`. */
export function monthSpendOf(entries: readonly TokenLedgerEntry[], month: string, repoOf: (jobId: string) => string | undefined, projectOf?: (jobId: string) => string | undefined): MonthSpend {
  const spend = periodSpendOf(entries, month, repoOf);
  if (!projectOf) return { month, ...spend, projects: {} };
  return { month, ...spend, projects: spendBy(entries.filter((e) => (e.last ?? e.readAt).startsWith(month)), projectOf) };
}

/** Whether a month cap is on: else no Decision reads the month's ledger. */
export const monthBudgetOn = (s: TokenBudgetSettings): boolean => s.monthTokens > 0 || s.repoMonthTokens > 0 || projectMonthBudgetOn(s);

/** Whether a month cap per project is on (part 10): else no Decision reads the jobs' attribution for it. */
export const projectMonthBudgetOn = (s: TokenBudgetSettings): boolean => s.projectMonthTokens > 0;

/** The words of the cap the spend reached, or undefined. */
const capReached = (spend: TokenSpend | undefined, tokens: number): string | undefined =>
  spend && tokens > 0 && spend.tokens >= tokens ? `token budget of ${tokensText(tokens)}` : undefined;

/**
 * Why a waiting job of `repo` is held by a day budget, or undefined: it is not. The day's cap covers every job; the
 * repository's, the jobs of a repository whose own spend reached it. The words do not change with the spend, so a
 * held job is held once, not again at each checkpoint.
 */
export function dayBudgetHold(repo: string | undefined, spend: DaySpend, s: TokenBudgetSettings): string | undefined {
  const until = 'until the next UTC day, or until an admin raises the budget.';
  const day = capReached(spend.total, s.dayTokens);
  if (day) return `Held by the token budget: the jobs used the day's ${day} on ${spend.day} (UTC). No job starts or goes on ${until}`;
  const own = repo === undefined ? undefined : capReached(spend.repos[repo], s.repoDayTokens);
  if (own) return `Held by the token budget: the jobs of ${repo} used its day's ${own} on ${spend.day} (UTC). No job of ${repo} starts or goes on ${until}`;
  return undefined;
}

/**
 * Why a waiting job of `repo` is held by a month budget, or undefined: as `dayBudgetHold`, for the UTC calendar month.
 * Part 10: then the cap of the job's `project`, when its project's month spend reached it.
 */
export function monthBudgetHold(repo: string | undefined, spend: MonthSpend, s: TokenBudgetSettings, project?: string): string | undefined {
  const until = 'until the next UTC month, or until an admin raises the budget.';
  const month = capReached(spend.total, s.monthTokens);
  if (month) return `Held by the token budget: the jobs used the month's ${month} in ${spend.month} (UTC). No job starts or goes on ${until}`;
  const own = repo === undefined ? undefined : capReached(spend.repos[repo], s.repoMonthTokens);
  if (own) return `Held by the token budget: the jobs of ${repo} used its month's ${own} in ${spend.month} (UTC). No job of ${repo} starts or goes on ${until}`;
  const theirs = project === undefined ? undefined : capReached(spend.projects?.[project], s.projectMonthTokens);
  if (theirs) return `Held by the token budget: the jobs of the project ${project} used its month's ${theirs} in ${spend.month} (UTC). No job of ${project} starts or goes on ${until}`;
  return undefined;
}
