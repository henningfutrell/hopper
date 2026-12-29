// The token ledger's words (issue #2302): token counts as a person reads them, and the ledger by day as the Dashboard's
// tokens over time stacks it (part 2); the token budget in Settings and Needs you (part 3); the waste signals and tokens
// per merged pull request (part 4); a job's model route and its budget (issue #2848). Pure.
import { goalOf } from './job.ts';
import type { Job, UsageAttribution, PerMergedPullRequest, TokenBudgetSettings, TokenRollupRow, TokenTotals, TokenWasteKind } from './wire.ts';

/** A token count in short: 950, 12.3k, 2.4M. */
export function tokenCount(n: number): string {
  if (n < 1000) return String(n);
  if (n < 1_000_000) return `${(n / 1000).toFixed(n < 10_000 ? 1 : 0)}k`;
  return `${(n / 1_000_000).toFixed(1)}M`;
}

/** Who and what a job's spend is attributed to, in one line (issue #3021 part 2): project, user, harness, then its tags. */
export function attributionLine(a: UsageAttribution, harness: string): string {
  const named = (v: string) => (v === '(unattributed)' ? 'unattributed' : v);
  const tags = Object.entries(a.tags).map(([k, v]) => `${k}: ${v}`).join(', ');
  return [`Project: ${named(a.project)}`, `User: ${named(a.user)}`, `Harness: ${harness}`, ...(tags ? [tags] : [])].join(' · ');
}

/** Its counts in one line: turns, input, output, cache read and cache write; its failed test runs when it has some. */
export const tokenLine = (t: TokenTotals): string =>
  `${t.turns} turns · ${tokenCount(t.input)} in · ${tokenCount(t.output)} out · ${tokenCount(t.cacheRead)} cache read · ${tokenCount(t.cacheWrite)} cache write`
  + (t.failedTests ? ` · ${t.failedTests} failed test run${t.failedTests === 1 ? '' : 's'}` : '');

type ModelRoute = NonNullable<Job['spec']['modelRoute']>;
const CHOICE_NAMES: Record<ModelRoute['choice'], string> = { cheap: 'Cheap model', strong: 'Strong model' };

/** A job's model route as its job view says it (issue #2848): the choice and model, why, and its budget against its spend. */
export function modelRouteLines(r: ModelRoute, spent: TokenTotals | undefined): { route: string; why: string; budget: string } {
  const escalated = r.escalated ? ` · escalated from the ${r.escalated.from} model` : '';
  return {
    route: `${CHOICE_NAMES[r.choice]}: ${r.model || 'the agent\'s default'}${escalated}`, why: r.why,
    budget: r.budget.jobTokens > 0 ? `Budget: ${tokenCount(spent ? tokensOf(spent) : 0)} of ${tokenCount(r.budget.jobTokens)} tokens spent` : 'Budget: the token budget\'s job cap',
  };
}

/** Each waste signal's name. */
export const WASTE_NAMES: Record<TokenWasteKind, string> = { no_progress: 'No progress', failing_tests: 'Failing tests', resume_loop: 'Resume loop', cache_churn: 'Cache churn' };

/** Tokens per merged pull request in one line, or that none was merged. */
export const perMergedLine = (p: PerMergedPullRequest): string =>
  p.pullRequests > 0 && p.tokens !== undefined
    ? `${tokenCount(Math.round(p.tokens))} tokens per merged pull request (${p.pullRequests} merged)`
    : 'No pull request merged in this range.';

/** Every token of a row: input, output, cache read and cache write. */
export const tokensOf = (t: Pick<TokenTotals, 'input' | 'output' | 'cacheRead' | 'cacheWrite'>): number => t.input + t.output + t.cacheRead + t.cacheWrite;

/** One stack of a day: a repository's or an account's tokens. */
export interface TokenDayPart { key: string; tokens: number }
/** One UTC day of tokens over time: its tokens, and its stacks, which sum to it. */
export interface TokenDay { day: string; tokens: number; parts: TokenDayPart[] }
export interface TokenStack { key: string; color: string }

const STACK_COLORS = ['var(--busy)', 'var(--ok)', 'var(--brand)', 'var(--question)', 'var(--operator)', 'var(--bad)'] as const;
/** The stack that holds what the biggest ones leave. */
export const OTHER = 'other';
const DAY = 86_400_000;

/**
 * The ledger by day, split by a second group (GET /api/usage/tokens?by=day&split=…), as `days` UTC days up to `today`
 * (`YYYY-MM-DD`): every day, one with no use too. The `most` biggest stacks over the range keep their own colour, the
 * biggest first; the rest are summed as `other`, so each day still sums to what the ledger says.
 */
export function tokenDays(groups: readonly TokenRollupRow[], days: number, today: string, most = STACK_COLORS.length - 1): { days: TokenDay[]; stacks: TokenStack[] } {
  const end = Date.parse(`${today}T00:00:00.000Z`);
  const keys = Array.from({ length: days }, (_, i) => new Date(end - (days - 1 - i) * DAY).toISOString().slice(0, 10));
  const byDay = new Map(groups.map((g) => [g.key, g]));
  const sizes = new Map<string, number>();
  for (const k of keys) for (const p of byDay.get(k)?.parts ?? []) sizes.set(p.key, (sizes.get(p.key) ?? 0) + tokensOf(p));
  const ranked = [...sizes].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).map(([k]) => k);
  const own = new Set(ranked.slice(0, most));
  const stacks: TokenStack[] = ranked.slice(0, most).map((key, i) => ({ key, color: STACK_COLORS[i % STACK_COLORS.length]! }));
  if (ranked.length > most) stacks.push({ key: OTHER, color: 'var(--muted-foreground)' });
  return {
    stacks,
    days: keys.map((day) => {
      const parts = new Map<string, TokenDayPart>();
      for (const p of byDay.get(day)?.parts ?? []) {
        const key = own.has(p.key) ? p.key : OTHER;
        parts.set(key, { key, tokens: (parts.get(key)?.tokens ?? 0) + tokensOf(p) });
      }
      const shown = stacks.flatMap((s) => (parts.has(s.key) ? [parts.get(s.key)!] : []));
      return { day, tokens: shown.reduce((n, p) => n + p.tokens, 0), parts: shown };
    }),
  };
}

/** Needs you's Budgets row (issue #2302, part 3): each parked job its token budget paused, with why. */
export const budgetPausedLines = (jobs: readonly Job[]): string[] =>
  jobs.filter((j) => j.status === 'parked' && j.budgetPaused).map((j) => `${goalOf(j)}: ${j.budgetPaused!.why} Pick it up to let it go on.`);

/** The token budget, what is on now: a sentence for each kind of cap. */
export function tokenBudgetSummary(s: TokenBudgetSettings): string {
  const cap = (tokens: number): string | undefined => (tokens > 0 ? `${tokenCount(tokens)} tokens` : undefined);
  const job = cap(s.jobTokens), day = cap(s.dayTokens), repo = cap(s.repoDayTokens);
  const month = cap(s.monthTokens), repoMonth = cap(s.repoMonthTokens), projectMonth = cap(s.projectMonthTokens);
  const lines = [
    job && `A job is paused when it used ${job}.`,
    day && `No job starts or goes on once the jobs used ${day} in a day (UTC).`,
    repo && `No job of a repository starts or goes on once its jobs used ${repo} in a day (UTC).`,
    month && `No job starts or goes on once the jobs used ${month} in a month (UTC).`,
    repoMonth && `No job of a repository starts or goes on once its jobs used ${repoMonth} in a month (UTC).`,
    projectMonth && `No job of a project starts or goes on once its jobs used ${projectMonth} in a month (UTC).`,
  ].filter((l): l is string => !!l);
  return lines.length ? lines.join(' ') : 'Off: no job is paused or held for what it spends.';
}

/** Each cap of the token budget, in tokens. */
export const TOKEN_BUDGET_CAPS = ['jobTokens', 'dayTokens', 'repoDayTokens', 'monthTokens', 'repoMonthTokens', 'projectMonthTokens'] as const satisfies readonly (keyof TokenBudgetSettings)[];

export type TokenBudgetDraft = Record<keyof TokenBudgetSettings, string>;

/** The change a save sends: only what differs (undefined: nothing to save), or why the draft is refused. An empty field is 0. */
export function tokenBudgetPatch(s: TokenBudgetSettings, d: TokenBudgetDraft): { ok: true; patch: Partial<TokenBudgetSettings> | undefined } | { ok: false; error: string } {
  const patch: Partial<TokenBudgetSettings> = {};
  for (const key of TOKEN_BUDGET_CAPS) {
    const n = Number(d[key].trim() || '0');
    if (!Number.isFinite(n) || n < 0 || !Number.isInteger(n)) return { ok: false, error: 'Tokens: a whole number from 0' };
    if (n !== s[key]) patch[key] = n;
  }
  return { ok: true, patch: Object.keys(patch).length > 0 ? patch : undefined };
}

/** Tokens over some days. */
export interface TokenSum { tokens: number }

/** One account's token ledger (issue #2966): its tokens today and over the last 7 days, and its days as one stack. */
export interface AccountLedger { today: TokenSum; week: TokenSum; days: TokenDay[]; stacks: TokenStack[] }

const WEEK = 7;

/**
 * One account's share of the ledger by day split by account (GET /api/usage/tokens?by=day&split=account), as `days` UTC days
 * up to `today`: for the Usage view of a usage source with no usage limits (an Enterprise plan), in place of its windows.
 * Only the jobs the hopper ran.
 */
export function accountLedger(groups: readonly TokenRollupRow[], account: string, days: number, today: string): AccountLedger {
  const own = groups.map((g) => ({ ...g, parts: (g.parts ?? []).filter((p) => p.key === account) }));
  const shown = tokenDays(own, days, today);
  const from = (n: number): string => new Date(Date.parse(`${today}T00:00:00.000Z`) - (n - 1) * DAY).toISOString().slice(0, 10);
  const sum = (since: string): TokenSum => own.filter((g) => g.key >= since && g.key <= today).flatMap((g) => g.parts)
    .reduce<TokenSum>((s, p) => ({ tokens: s.tokens + tokensOf(p) }), { tokens: 0 });
  return { today: sum(today), week: sum(from(WEEK)), days: shown.days, stacks: shown.stacks };
}
