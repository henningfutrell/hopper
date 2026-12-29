// The financials' budget view (issue #3022 part 3, design.md "Financials"): each token cap of the token budget (issue
// #2302) that is on, against what it counts now — a running job's tokens since its run began, or since a person let it go
// on; today's and this month's tokens (UTC), in all and per repository —, with its share, whether it is reached, and for a
// month cap a run-rate forecast to the month's end. It shows the caps as the budget pause and hold count them. Part 10:
// each project's month cap against its tokens this month. Pure.
import type { DaySpend, MonthSpend, TokenBudgetSettings, TokenSpend } from './token-budget.ts';

/** A token cap of the token budget. */
export type BudgetCap = 'jobTokens' | 'dayTokens' | 'repoDayTokens' | 'monthTokens' | 'repoMonthTokens' | 'projectMonthTokens';

/** A month cap's run-rate forecast: the tokens used, over the days gone of the month, times its days. */
export interface BudgetForecast { method: 'run_rate'; used: number; elapsedDays: number; days: number; forecastUsed: number }

/**
 * One cap against its tokens. `window`: what it counts — a job's run, the UTC day (`period` `YYYY-MM-DD`) or month
 * (`YYYY-MM`). `key`: the job's id, the repository, the project (`project`, part 10) or `all`. `share` is used over limit.
 */
export interface BudgetUse {
  cap: BudgetCap; window: 'job' | 'day' | 'month'; key: string; title?: string; repo?: string; project?: string; period?: string;
  limit: number; used: number; share: number; reached: boolean; forecast?: BudgetForecast;
}

/** A running job, what it used, and what it had used when a person let it go on past its budget. */
export interface RunningSpend { jobId: string; title?: string | undefined; repo?: string | undefined; spend: TokenSpend; from?: TokenSpend | undefined }

const DAY_MS = 86_400_000;

/** The cap when it is on, against `used`. */
function use(s: TokenBudgetSettings, cap: BudgetCap, used: number, base: Pick<BudgetUse, 'window' | 'key' | 'title' | 'repo' | 'project' | 'period'>): BudgetUse[] {
  const limit = s[cap];
  if (!(limit > 0)) return [];
  const clean = Object.fromEntries(Object.entries(base).filter(([, v]) => v !== undefined)) as typeof base;
  return [{ cap, ...clean, limit, used, share: used / limit, reached: used >= limit }];
}

/** The month of `now` (UTC): how many of its days are gone (at least an hour), and how many it has. */
function monthDays(now: Date): { elapsedDays: number; days: number } {
  const from = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1), to = Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1);
  const days = Math.round((to - from) / DAY_MS);
  return { elapsedDays: Math.min(days, Math.max((now.getTime() - from) / DAY_MS, 1 / 24)), days };
}

/** Each cap that is on, against its tokens; the nearest to its cap first, then by cap and key. */
export function budgetUses(o: { budget: TokenBudgetSettings; now: Date; day: DaySpend; month: MonthSpend; running: readonly RunningSpend[] }): BudgetUse[] {
  const { budget: s, day, month } = o;
  const { elapsedDays, days } = monthDays(o.now);
  const withForecast = (u: BudgetUse): BudgetUse => ({ ...u, forecast: { method: 'run_rate', used: u.used, elapsedDays, days, forecastUsed: (u.used / elapsedDays) * days } });
  const out: BudgetUse[] = [
    ...o.running.flatMap((j) => use(s, 'jobTokens', j.spend.tokens - (j.from?.tokens ?? 0), { window: 'job', key: j.jobId, title: j.title, repo: j.repo })),
    ...use(s, 'dayTokens', day.total.tokens, { window: 'day', key: 'all', period: day.day }),
    ...Object.entries(day.repos).flatMap(([repo, spend]) => use(s, 'repoDayTokens', spend.tokens, { window: 'day', key: repo, repo, period: day.day })),
    ...use(s, 'monthTokens', month.total.tokens, { window: 'month', key: 'all', period: month.month }).map(withForecast),
    ...Object.entries(month.repos).flatMap(([repo, spend]) => use(s, 'repoMonthTokens', spend.tokens, { window: 'month', key: repo, repo, period: month.month }).map(withForecast)),
    ...Object.entries(month.projects ?? {}).flatMap(([project, spend]) => use(s, 'projectMonthTokens', spend.tokens, { window: 'month', key: project, project, period: month.month }).map(withForecast)),
  ];
  return out.sort((a, b) => b.share - a.share || a.cap.localeCompare(b.cap) || a.key.localeCompare(b.key));
}
