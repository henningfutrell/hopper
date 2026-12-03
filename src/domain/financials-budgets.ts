// The financials' budget view (issue #3022 part 3, design.md "Financials"): each cap of the token budget (issue #2302)
// that is on, against what it counts now — a running job's spend since its run began, or since a person let it go on;
// today's and this month's spend (UTC), in all and per repository —, with its share, whether it is reached, and for a
// month cap a run-rate forecast to the month's end. It shows the caps as the budget pause and hold count them. Part 8:
// each usage source's account day budget (issue #2966) against its account's spend today, as its reading counts it. Part
// 10: each project's month cap against its spend this month. Pure.
import type { DaySpend, MonthSpend, TokenBudgetSettings, TokenSpend } from './token-budget.ts';

/** A cap of the token budget, or (part 8) a usage source's account day budget (`dayCostUsd` of the source). */
export type BudgetCap = keyof TokenBudgetSettings | 'accountDayCostUsd';

/** A month cap's run-rate forecast: what was used, over the days gone of the month, times its days. */
export interface BudgetForecast { method: 'run_rate'; used: number; elapsedDays: number; days: number; forecastUsed: number }

/**
 * One cap against its spend. `window`: what it counts — a job's run, the UTC day (`period` `YYYY-MM-DD`) or month
 * (`YYYY-MM`). `key`: the job's id, the repository, the project (`project`, part 10), `all`, or for an account day budget its usage source (`source`, with
 * its account's identity as `account` when it read one). `unit`: `tokens` or `USD`; `share` is used over limit.
 */
export interface BudgetUse {
  cap: BudgetCap; window: 'job' | 'day' | 'month'; key: string; title?: string; repo?: string; project?: string; source?: string; account?: string; period?: string;
  unit: 'tokens' | 'USD'; limit: number; used: number; share: number; reached: boolean; forecast?: BudgetForecast;
}

/** A running job, what it spent, and what it had spent when a person let it go on past its budget. */
export interface RunningSpend { jobId: string; title?: string | undefined; repo?: string | undefined; spend: TokenSpend; from?: TokenSpend | undefined }

/** A usage source's account day budget (issue #2966) and what its account spent on the UTC day `day`, in US dollars. */
export interface AccountDaySpend { source: string; account?: string | undefined; day: string; limit: number; used: number }

const DAY_MS = 86_400_000;
const PAIRS = {
  job: ['jobTokens', 'jobCostUsd'], day: ['dayTokens', 'dayCostUsd'], repoDay: ['repoDayTokens', 'repoDayCostUsd'],
  month: ['monthTokens', 'monthCostUsd'], repoMonth: ['repoMonthTokens', 'repoMonthCostUsd'], projectMonth: ['projectMonthTokens', 'projectMonthCostUsd'],
} as const satisfies Record<string, readonly [keyof TokenBudgetSettings, keyof TokenBudgetSettings]>;

/** The caps of a pair that are on, each against `spend`. */
function uses(s: TokenBudgetSettings, pair: readonly [keyof TokenBudgetSettings, keyof TokenBudgetSettings], spend: TokenSpend, base: Pick<BudgetUse, 'window' | 'key' | 'title' | 'repo' | 'project' | 'period'>): BudgetUse[] {
  return pair.flatMap((cap, i) => {
    const limit = s[cap];
    if (!(limit > 0)) return [];
    const used = i === 0 ? spend.tokens : spend.costUsd;
    const clean = Object.fromEntries(Object.entries(base).filter(([, v]) => v !== undefined)) as typeof base;
    return [{ cap, ...clean, unit: i === 0 ? 'tokens' as const : 'USD' as const, limit, used, share: used / limit, reached: used >= limit }];
  });
}

/** The month of `now` (UTC): how many of its days are gone (at least an hour), and how many it has. */
function monthDays(now: Date): { elapsedDays: number; days: number } {
  const from = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1), to = Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1);
  const days = Math.round((to - from) / DAY_MS);
  return { elapsedDays: Math.min(days, Math.max((now.getTime() - from) / DAY_MS, 1 / 24)), days };
}

/** Each cap that is on, against its spend; the nearest to its cap first, then by cap and key. */
export function budgetUses(o: { budget: TokenBudgetSettings; now: Date; day: DaySpend; month: MonthSpend; running: readonly RunningSpend[]; accountDays?: readonly AccountDaySpend[] }): BudgetUse[] {
  const { budget: s, day, month } = o;
  const { elapsedDays, days } = monthDays(o.now);
  const withForecast = (u: BudgetUse): BudgetUse => ({ ...u, forecast: { method: 'run_rate', used: u.used, elapsedDays, days, forecastUsed: (u.used / elapsedDays) * days } });
  const out: BudgetUse[] = [
    ...o.running.flatMap((j) => uses(s, PAIRS.job, { tokens: j.spend.tokens - (j.from?.tokens ?? 0), costUsd: j.spend.costUsd - (j.from?.costUsd ?? 0) }, { window: 'job', key: j.jobId, title: j.title, repo: j.repo })),
    ...uses(s, PAIRS.day, day.total, { window: 'day', key: 'all', period: day.day }),
    ...Object.entries(day.repos).flatMap(([repo, spend]) => uses(s, PAIRS.repoDay, spend, { window: 'day', key: repo, repo, period: day.day })),
    ...uses(s, PAIRS.month, month.total, { window: 'month', key: 'all', period: month.month }).map(withForecast),
    ...Object.entries(month.repos).flatMap(([repo, spend]) => uses(s, PAIRS.repoMonth, spend, { window: 'month', key: repo, repo, period: month.month }).map(withForecast)),
    ...Object.entries(month.projects ?? {}).flatMap(([project, spend]) => uses(s, PAIRS.projectMonth, spend, { window: 'month', key: project, project, period: month.month }).map(withForecast)),
    ...(o.accountDays ?? []).filter((a) => a.limit > 0).map((a): BudgetUse => ({
      cap: 'accountDayCostUsd', window: 'day', key: a.source, source: a.source, ...(a.account !== undefined ? { account: a.account } : {}), period: a.day,
      unit: 'USD', limit: a.limit, used: a.used, share: a.used / a.limit, reached: a.used >= a.limit,
    })),
  ];
  return out.sort((a, b) => b.share - a.share || a.cap.localeCompare(b.cap) || a.key.localeCompare(b.key));
}
