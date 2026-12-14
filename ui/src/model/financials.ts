// The financials' words (issue #3022 part 2, design.md "Financials"): the query of GET /api/usage/financials, the rows
// sorted and filtered as the Financials view shows them, and the forecast and the unit cost with their inputs, so a person
// can check them on hover; part 3, each budget against its spend (part 8: an account day budget too); part 4, the columns shown and the decimals of money, from
// the financials settings; part 5, the groups by attribution, provider, harness and billing mode, the tag key and the
// project filter, and the billed cost as a column; issue #3321, the groups by caller and by class (job or supporting). Pure.
import { tokenCount } from './token-ledger.ts';
import type { BudgetUse, FinancialColumn, FinancialGroup, FinancialRangeKind, FinancialRow, Forecast, TagKey, UnitCost } from './wire.ts';

export const GROUPS = ['project', 'repo', 'user', 'tag', 'class', 'caller', 'model', 'provider', 'tier', 'kind', 'harness', 'account', 'billing_mode', 'machine', 'day', 'job'] as const satisfies readonly FinancialGroup[];
export const GROUP_NAMES: Record<FinancialGroup, string> = {
  repo: 'Repository', model: 'Model', tier: 'Model tier', kind: 'Work kind', account: 'Account', machine: 'Machine', day: 'Day', job: 'Job',
  user: 'User', project: 'Project', tag: 'Tag', provider: 'Provider', harness: 'Harness', billing_mode: 'Billing mode',
  caller: 'Caller', class: 'Job or supporting',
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
export const SORT_COLUMNS = ['key', 'jobs', 'tokens', 'costUsd', 'billedUsd', 'share', 'change', 'forecast', 'cacheReadRatio'] as const;
export type SortColumn = (typeof SORT_COLUMNS)[number];
export type SortDir = 'asc' | 'desc';

/** The columns of the rows, in their order, with their headers. */
export const COLUMNS: readonly { col: FinancialColumn; label: string }[] = [
  { col: 'jobs', label: 'Jobs' }, { col: 'tokens', label: 'Tokens' }, { col: 'costUsd', label: 'Equivalent cost' }, { col: 'billedUsd', label: 'Billed cost' }, { col: 'share', label: 'Share' },
  { col: 'change', label: 'Change' }, { col: 'forecast', label: 'Forecast' }, { col: 'cacheReadRatio', label: 'Cache read' },
];
/** The columns the settings show, in their order. */
export const shownColumns = (shown: readonly FinancialColumn[]): { col: FinancialColumn; label: string }[] => COLUMNS.filter((c) => shown.includes(c.col));

const valueOf = (r: FinancialRow, c: SortColumn): number | string | undefined => (c === 'forecast' ? r.forecast?.forecastUsd : c === 'billedUsd' ? r.cost?.billedUsd : r[c]);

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

/** How the view shows money (part 4, part 9): the decimals, and the currency at its rate per US dollar. */
export interface MoneyFormat { decimals: number; code: string; perUsd: number }
const usdAt = (decimals: number): MoneyFormat => ({ decimals, code: 'USD', perUsd: 1 });
/** Money in the format: US dollars as `$1.23`; another currency at its rate, as the browser writes it (`€1.13`). A number is the decimals, in US dollars. */
export function money(usd: number, f: MoneyFormat | number = 2): string {
  const m = typeof f === 'number' ? usdAt(f) : f, amount = usd * m.perUsd;
  if (m.code === 'USD') return `$${amount.toFixed(m.decimals)}`;
  return new Intl.NumberFormat('en-US', { style: 'currency', currency: m.code, currencyDisplay: 'narrowSymbol', minimumFractionDigits: m.decimals, maximumFractionDigits: m.decimals }).format(amount);
}
/** A cost in the format, `~` before it when part of it has no known price. */
export const cost = (t: { costUsd: number; costKnown: boolean }, f: MoneyFormat | number = 2): string => `${t.costKnown ? '' : '~'}${money(t.costUsd, f)}`;
/** The money format a view was read with: its decimals (part 4) and currency (part 9); US dollars and 2 decimals from a daemon before them. */
export const moneyOf = (v: { settings?: { decimals: number; currency?: { code: string; perUsd: number } } }): MoneyFormat =>
  ({ decimals: v.settings?.decimals ?? 2, code: v.settings?.currency?.code ?? 'USD', perUsd: v.settings?.currency?.perUsd ?? 1 });
/** What the view says of a currency that is not US dollars; undefined for US dollars. */
export const currencyNote = (f: MoneyFormat): string | undefined => (f.code === 'USD' && f.perUsd === 1
  ? undefined
  : `Money shows in ${f.code} at ${f.perUsd} per US dollar, the rate set in Settings, Financials. The API and the exports answer US dollars.`);
export const percent = (n: number): string => `${Math.round(n * 100)}%`;

/** The change against the period before: +12%, -5%, 0%, or new when the period before spent none. */
export const changeText = (change: number | undefined): string =>
  change === undefined ? 'new' : `${change > 0 ? '+' : ''}${Math.round(change * 100)}%`;

/** The forecast's inputs, as its hover says them: the run rate, or the trailing average (part 4). */
export const forecastTitle = (f: Forecast, d: MoneyFormat | number = 2): string => f.method === 'run_rate'
  ? `Run rate: ${money(f.spentUsd, d)} spent in ${f.elapsedDays.toFixed(1)} of ${f.days} days, so ${money(f.forecastUsd, d)} by the end of the range.`
  : `Trailing average: ${money(f.trailingUsd, d)} in the last ${f.trailingDays} days, so ${money(f.trailingUsd / f.trailingDays, d)} a day for the ${Math.max(0, f.days - f.elapsedDays).toFixed(1)} days left, on top of the ${money(f.spentUsd, d)} spent: ${money(f.forecastUsd, d)} by the end of the range.`;

/** The unit cost's inputs, as its hover says them. */
export const spreadTitle = (u: UnitCost, d: MoneyFormat | number = 2): string =>
  `${u.count} merged pull request${u.count === 1 ? '' : 's'}: mean ${money(u.meanUsd, d)}, median ${money(u.medianUsd, d)}, worst decile ${money(u.worstDecileUsd, d)} (the 90th percentile), ${tokenCount(Math.round(u.meanTokens))} tokens on average.`;

/** The groups the token ledger can split its days by (GET /api/usage/tokens `split`; a tag needs its key, so not a tag). */
const SPLITS: readonly string[] = ['repo', 'model', 'account', 'machine', 'user', 'project', 'provider', 'harness', 'billing_mode', 'caller', 'class'];
/** What the chart of the range's days stacks by: the group, when the ledger can split by it, else the model. */
export const chartSplit = (by: FinancialGroup): string => (SPLITS.includes(by) ? by : 'model');

/** A budget against its spend (part 3): what it counts, used of its limit, its share, and whether it is reached. */
export function budgetText(u: BudgetUse, d: MoneyFormat | number = 2): string {
  // Part 8: an account day budget is the account's (issue #2966), named by its identity when its usage source read one.
  if (u.cap === 'accountDayCostUsd') {
    const who = u.account ? `Account ${u.account} (${u.key})` : `Account of ${u.key}`;
    return `${who}, today (${u.period}): ${money(u.used, d)} of ${money(u.limit, d)} (${percent(u.share)})${u.reached ? ', reached' : ''}`;
  }
  const who = u.window === 'job' ? (u.title ?? u.key) : u.key === 'all' ? 'All jobs' : u.project !== undefined ? `Project ${u.project}` : u.key;
  const when = u.window === 'job' ? 'this run' : u.window === 'day' ? `today (${u.period})` : `this month (${u.period})`;
  const amount = (n: number) => (u.unit === 'USD' ? money(n, d) : tokenCount(n));
  return `${who}, ${when}: ${amount(u.used)} of ${amount(u.limit)}${u.unit === 'tokens' ? ' tokens' : ''} (${percent(u.share)})${u.reached ? ', reached' : ''}`;
}

/** A month cap's forecast with its inputs, or what an account day budget does, as its hover says it; undefined for any other cap. */
export function budgetTitle(u: BudgetUse, d: MoneyFormat | number = 2): string | undefined {
  if (u.cap === 'accountDayCostUsd') return `The account day budget of the usage source ${u.key}: at it or over it, the jobs of its account run on the soft lanes only.`;
  const f = u.forecast;
  if (!f) return undefined;
  const amount = (n: number) => (u.unit === 'USD' ? money(n, d) : `${tokenCount(n)} tokens`);
  return `Run rate: ${amount(f.used)} used in ${f.elapsedDays.toFixed(1)} of ${f.days} days, so ${amount(f.forecastUsed)} by the end of the month.`;
}
