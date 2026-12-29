// The financials' words (issue #3022 part 2, design.md "Financials"): the query of GET /api/usage/financials, the rows
// sorted and filtered as the Financials view shows them, and the forecast and the tokens per merged pull request with their
// inputs, so a person can check them on hover; part 3, each token cap against its tokens; part 4, the columns shown, from
// the financials settings; part 5, the groups by attribution and harness, the tag key and the project filter; issue #3321,
// the groups by caller and by class (job or supporting). Every figure is a token count. Pure.
import { tokenCount } from './token-ledger.ts';
import type { BudgetUse, FinancialColumn, FinancialGroup, FinancialRangeKind, FinancialRow, Forecast, TagKey, UnitTokens } from './wire.ts';

export const GROUPS = ['project', 'repo', 'user', 'tag', 'class', 'caller', 'model', 'tier', 'kind', 'harness', 'account', 'machine', 'day', 'job'] as const satisfies readonly FinancialGroup[];
export const GROUP_NAMES: Record<FinancialGroup, string> = {
  repo: 'Repository', model: 'Model', tier: 'Model tier', kind: 'Work kind', account: 'Account', machine: 'Machine', day: 'Day', job: 'Job',
  user: 'User', project: 'Project', tag: 'Tag', harness: 'Harness', caller: 'Caller', class: 'Job or supporting',
};
/** The tag keys a `tag` group takes (issue #3021 part 2), the first the default. */
export const TAG_KEYS = ['team', 'feature', 'environment', 'cost_center', 'product'] as const satisfies readonly TagKey[];
export const TAG_NAMES: Record<TagKey, string> = { team: 'Team', feature: 'Feature', environment: 'Environment', cost_center: 'Cost center', product: 'Product' };
export const RANGES = ['day', 'week', 'month', 'custom'] as const satisfies readonly FinancialRangeKind[];
export const RANGE_NAMES: Record<FinancialRangeKind, string> = { day: 'Today', week: 'Last 7 days', month: 'This month', custom: 'Custom' };

/** What the view asks for: a range (with its dates when custom; none: the settings' default range), a group, a row's key to drill down, a format to export. */
export interface FinancialsQuery { range?: FinancialRangeKind; from?: string; to?: string; by: FinancialGroup; tag?: TagKey; repo?: string; model?: string; project?: string; key?: string; format?: 'csv' | 'json' }

const ORDER = ['range', 'from', 'to', 'by', 'tag', 'repo', 'model', 'project', 'key', 'format'] as const;

/** The read of a query, its parameters in a fixed order, those not set left out. */
export function financialsPath(q: Partial<Record<(typeof ORDER)[number], string | undefined>>): string {
  const p = new URLSearchParams();
  for (const k of ORDER) { const v = q[k]; if (v !== undefined && v !== '') p.set(k, v); }
  return `/api/usage/financials?${p}`;
}

/** The columns a person sorts the rows by. */
export const SORT_COLUMNS = ['key', 'jobs', 'tokens', 'share', 'change', 'forecast', 'cacheReadRatio', 'turns', 'input', 'output', 'cacheRead', 'cacheWrite', 'failedTests'] as const;
export type SortColumn = (typeof SORT_COLUMNS)[number];
export type SortDir = 'asc' | 'desc';

/** The columns of the rows, in their order, with their headers. */
export const COLUMNS: readonly { col: FinancialColumn; label: string }[] = [
  { col: 'jobs', label: 'Jobs' }, { col: 'tokens', label: 'Tokens' }, { col: 'share', label: 'Share' },
  { col: 'change', label: 'Change' }, { col: 'forecast', label: 'Forecast' }, { col: 'cacheReadRatio', label: 'Cache read share' },
];
/** The columns the settings show, in their order. */
export const shownColumns = (shown: readonly FinancialColumn[]): { col: FinancialColumn; label: string }[] => COLUMNS.filter((c) => shown.includes(c.col));
/** The counts each row always shows after the settings' columns (issue #3501 part 2): what the agents' logs report, no figure worked out. */
export type CountColumn = 'turns' | 'input' | 'output' | 'cacheRead' | 'cacheWrite' | 'failedTests';
export const COUNT_COLUMNS: readonly { col: CountColumn; label: string }[] = [
  { col: 'turns', label: 'Turns' }, { col: 'input', label: 'Input' }, { col: 'output', label: 'Output' },
  { col: 'cacheRead', label: 'Cache read' }, { col: 'cacheWrite', label: 'Cache write' }, { col: 'failedTests', label: 'Failed test runs' },
];

const valueOf = (r: FinancialRow, c: SortColumn): number | string | undefined => (c === 'forecast' ? r.forecast?.forecastTokens : c === 'failedTests' ? (r.failedTests ?? 0) : r[c]);

/** The rows sorted by a column; a row with no value in it (no change, no forecast) last either way, then by key. */
export function sortRows(rows: readonly FinancialRow[], by: SortColumn, dir: SortDir): FinancialRow[] {
  const sign = dir === 'asc' ? 1 : -1;
  return [...rows].sort((a, b) => {
    const x = valueOf(a, by), y = valueOf(b, by);
    if (x === undefined || y === undefined) return x === y ? a.key.localeCompare(b.key) : x === undefined ? 1 : -1;
    const c = typeof x === 'string' || typeof y === 'string' ? String(x).localeCompare(String(y)) : x - y;
    return c * sign || a.key.localeCompare(b.key);
  });
}

/** The rows whose key holds the text, case ignored; every row for no text. */
export function filterRows(rows: readonly FinancialRow[], text: string): FinancialRow[] {
  const t = text.trim().toLowerCase();
  return t ? rows.filter((r) => r.key.toLowerCase().includes(t)) : [...rows];
}

/** A token count in short, with its unit: 12.3k tokens. */
export const tokens = (n: number): string => `${tokenCount(Math.round(n))} tokens`;
export const percent = (n: number): string => `${Math.round(n * 100)}%`;

/** The change against the period before: +12%, -5%, 0%, or new when the period before used none. */
export const changeText = (change: number | undefined): string =>
  change === undefined ? 'new' : `${change > 0 ? '+' : ''}${Math.round(change * 100)}%`;

/** The forecast's inputs, as its hover says them: the run rate, or the trailing average (part 4). */
export const forecastTitle = (f: Forecast): string => f.method === 'run_rate'
  ? `Run rate: ${tokens(f.usedTokens)} used in ${f.elapsedDays.toFixed(1)} of ${f.days} days, so ${tokens(f.forecastTokens)} by the end of the range.`
  : `Trailing average: ${tokens(f.trailingTokens)} in the last ${f.trailingDays} days, so ${tokens(f.trailingTokens / f.trailingDays)} a day for the ${Math.max(0, f.days - f.elapsedDays).toFixed(1)} days left, on top of the ${tokens(f.usedTokens)} used: ${tokens(f.forecastTokens)} by the end of the range.`;

/** The tokens per merged pull request with their inputs, as its hover says them. */
export const spreadTitle = (u: UnitTokens): string =>
  `${u.count} merged pull request${u.count === 1 ? '' : 's'}: mean ${tokens(u.mean)}, median ${tokens(u.median)}, worst decile ${tokens(u.worstDecile)} (the 90th percentile).`;

/** The groups the token ledger can split its days by (GET /api/usage/tokens `split`; a tag needs its key, so not a tag). */
const SPLITS: readonly string[] = ['repo', 'model', 'account', 'machine', 'user', 'project', 'harness', 'caller', 'class'];
/** What the chart of the range's days stacks by: the group, when the ledger can split by it, else the model. */
export const chartSplit = (by: FinancialGroup): string => (SPLITS.includes(by) ? by : 'model');

/** A token cap against its tokens (part 3): what it counts, used of its limit, its share, and whether it is reached. */
export function budgetText(u: BudgetUse): string {
  const who = u.window === 'job' ? (u.title ?? u.key) : u.key === 'all' ? 'All jobs' : u.project !== undefined ? `Project ${u.project}` : u.key;
  const when = u.window === 'job' ? 'this run' : u.window === 'day' ? `today (${u.period})` : `this month (${u.period})`;
  return `${who}, ${when}: ${tokenCount(u.used)} of ${tokenCount(u.limit)} tokens (${percent(u.share)})${u.reached ? ', reached' : ''}`;
}

/** A month cap's forecast with its inputs, as its hover says it; undefined for any other cap. */
export function budgetTitle(u: BudgetUse): string | undefined {
  const f = u.forecast;
  return f ? `Run rate: ${tokens(f.used)} used in ${f.elapsedDays.toFixed(1)} of ${f.days} days, so ${tokens(f.forecastUsed)} by the end of the month.` : undefined;
}
