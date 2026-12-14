// The financials (issue #3022, design.md "Financials"): the token ledger (issue #2302) read as money — spend by repository,
// model, model tier, job kind, account, machine, day or job over a range, against the period before; a run-rate forecast to
// the range's end; the unit cost of a merged pull request with its spread; the model mix and the oversized jobs (a small job
// on the strong tier, issue #2848, and what the cheap tier would have cost); the cache read ratio and its sharp drops. Every
// cost is the ledger's list-price equivalent, priced by the user's price book (issue #3021, `pricing`; absent: the shipped
// prices). Part 4: the forecast method, the oversized and cache shift thresholds come from the financials settings
// (financials-settings.ts). Part 5: groups by the job's attribution (issue #3021: user, project, one tag key's values), the
// model's provider, the job's harness and the account's billing mode; the billed cost is a column apart. Counts and metadata only. Pure.
import type { BudgetUse } from './financials-budgets.ts';
import { DEFAULT_FINANCIALS_SETTINGS, type FinancialsSettings } from './financials-settings.ts';
import { estimatedCostUsd, sumTokenUse, type TokenLedgerEntry, type TokenTotals } from './token-usage.ts';
import { SHIPPED_PRICING, type Pricing } from './price-book.ts';
import { UNATTRIBUTED } from './usage-attribution.ts';
import { callerOfRow, classOfRow } from './call-spend.ts';

export const FINANCIAL_GROUPS = ['repo', 'model', 'tier', 'kind', 'account', 'machine', 'day', 'job', 'user', 'project', 'tag', 'provider', 'harness', 'billing_mode', 'caller', 'class'] as const;
export type FinancialGroup = (typeof FINANCIAL_GROUPS)[number];
export const FINANCIAL_RANGES = ['day', 'week', 'month', 'custom'] as const;
export type FinancialRangeKind = (typeof FINANCIAL_RANGES)[number];

/** The fixed limits of the financials: the most rows of a drill down and of the oversized jobs. Its thresholds are settings (part 4). */
export const FINANCIALS = { drillRows: 100, oversizedRows: 20 } as const;

/** A model alias as an agent CLI takes it, as the price list names its newest model. */
const ALIASES: Record<string, string> = { opus: 'claude-opus-5-5', sonnet: 'claude-sonnet-5-5', haiku: 'claude-haiku-4-5', fable: 'claude-fable-5-1' };
export const modelOfAlias = (model: string): string => ALIASES[model] ?? model;

/** A range of UTC time, `from` inclusive, `to` exclusive, and the period before it. `days`: its length. */
export interface FinancialRange { range: FinancialRangeKind; from: string; to: string; days: number; previous: { from: string; to: string; days: number } }

const DAY_MS = 86_400_000;
const midnight = (d: Date): number => Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate());
const iso = (ms: number): string => new Date(ms).toISOString();
const dateMs = (s: string): number => Date.parse(`${s}T00:00:00.000Z`);

/**
 * The range a request names, at `now`. `day`: today (UTC); `week`: the last 7 UTC days, today in them; `month` (the
 * default): this calendar month, so far, against the whole month before; `custom`: from `from` to `to`, both UTC dates and
 * both in it, against as many days before it. Undefined for a custom range with no dates or `to` before `from`.
 */
export function financialRange(range: FinancialRangeKind, now: Date, custom?: { from?: string | undefined; to?: string | undefined }): FinancialRange | undefined {
  const today = midnight(now);
  const span = (from: number, to: number, pFrom: number): FinancialRange => ({
    range, from: iso(from), to: iso(to), days: Math.round((to - from) / DAY_MS), previous: { from: iso(pFrom), to: iso(from), days: Math.round((from - pFrom) / DAY_MS) },
  });
  switch (range) {
    case 'day': return span(today, today + DAY_MS, today - DAY_MS);
    case 'week': return span(today - 6 * DAY_MS, today + DAY_MS, today - 13 * DAY_MS);
    case 'month': {
      const y = now.getUTCFullYear(), m = now.getUTCMonth();
      return span(Date.UTC(y, m, 1), Date.UTC(y, m + 1, 1), Date.UTC(y, m - 1, 1));
    }
    case 'custom': {
      if (!custom?.from || !custom.to) return undefined;
      const from = dateMs(custom.from), to = dateMs(custom.to) + DAY_MS;
      if (!(to > from)) return undefined;
      return span(from, to, from - (to - from));
    }
  }
}

/** When a ledger row counts: its session's last counted message, as the ledger's `day` group counts it. */
export const entryAt = (e: TokenLedgerEntry): string => e.last ?? e.readAt;
export const inRange = (e: TokenLedgerEntry, r: { from: string; to: string }): boolean => entryAt(e) >= r.from && entryAt(e) < r.to;

/**
 * What the financials need to know of a job: its repository, its work kind, size and model tier (issue #2848), its title;
 * part 5, its attribution (issue #3021: `user`, `project`, and `tag`, the value of the tag key the query groups by) and its
 * executor (`harness`).
 */
export interface FinancialJobFacts {
  repo?: string | undefined; kind?: string | undefined; size?: string | undefined; tier?: string | undefined; title?: string | undefined;
  user?: string | undefined; project?: string | undefined; tag?: string | undefined; harness?: string | undefined;
  /** The caller of a helper run's job (issue #3321): its spend is that helper's supporting calls. */
  helper?: string | undefined;
}
export type FactsOf = (jobId: string) => FinancialJobFacts | undefined;

const NONE = '(none)';

/** A row's group. `provider` (the model's, as its price names it) and `billing_mode` (the account's) read the pricing. */
export function groupKey(e: TokenLedgerEntry, by: FinancialGroup, facts: FactsOf, pricing: Pricing = SHIPPED_PRICING): string {
  switch (by) {
    case 'repo': return facts(e.jobId)?.repo ?? NONE;
    case 'model': return e.model;
    case 'tier': return facts(e.jobId)?.tier ?? NONE;
    case 'kind': return facts(e.jobId)?.kind ?? NONE;
    case 'account': return e.account ?? NONE;
    case 'machine': return e.machineId ?? NONE;
    case 'day': return entryAt(e).slice(0, 10);
    case 'job': return e.jobId || NONE;
    case 'user': return facts(e.jobId)?.user ?? UNATTRIBUTED;
    case 'project': return facts(e.jobId)?.project ?? UNATTRIBUTED;
    case 'tag': return facts(e.jobId)?.tag || UNATTRIBUTED;
    case 'provider': return pricing.priceOf(e.model, entryAt(e))?.provider ?? NONE;
    case 'harness': return facts(e.jobId)?.harness ?? NONE;
    case 'billing_mode': return pricing.modeOf(e.account);
    case 'caller': return callerOfRow(e, (id) => facts(id)?.helper);
    case 'class': return classOfRow(e, (id) => facts(id)?.helper);
  }
}

/** Every token: input, output, cache read and cache write. */
export const tokensOf = (t: TokenTotals): number => t.input + t.output + t.cacheRead + t.cacheWrite;
/** What share of the input the cache answered: cache read over input, cache read and cache write; undefined with none. */
export const cacheReadRatio = (t: TokenTotals): number | undefined => { const all = t.input + t.cacheRead + t.cacheWrite; return all > 0 ? t.cacheRead / all : undefined };

/**
 * A forecast to the range's end, with its inputs, to check it. `run_rate`: the spend so far, over the days gone of the
 * range, times the range's days. `trailing_average` (part 4): the spend so far, and the average day of the `trailingDays`
 * up to now (`trailingUsd` over them) for each day left of the range. For a range that has ended, either is what it spent.
 */
export type Forecast =
  | { method: 'run_rate'; spentUsd: number; elapsedDays: number; days: number; forecastUsd: number }
  | { method: 'trailing_average'; spentUsd: number; elapsedDays: number; days: number; trailingDays: number; trailingUsd: number; forecastUsd: number };

const elapsedOf = (r: FinancialRange, now: Date): number => Math.min(r.days, Math.max((now.getTime() - Date.parse(r.from)) / DAY_MS, 1 / 24));

export function runRate(spentUsd: number, r: FinancialRange, now: Date): Forecast {
  const elapsedDays = elapsedOf(r, now);
  return { method: 'run_rate', spentUsd, elapsedDays, days: r.days, forecastUsd: elapsedDays > 0 ? (spentUsd / elapsedDays) * r.days : spentUsd };
}

/** How to forecast: by the run rate, or by the trailing average with the trailing days' spend. */
export type ForecastBasis = { method: 'run_rate' } | { method: 'trailing_average'; trailingDays: number; trailingUsd: number };

export function forecastOf(basis: ForecastBasis, spentUsd: number, r: FinancialRange, now: Date): Forecast {
  if (basis.method === 'run_rate') return runRate(spentUsd, r, now);
  const elapsedDays = elapsedOf(r, now), left = Math.max(0, r.days - elapsedDays);
  const { trailingDays, trailingUsd } = basis;
  return { method: 'trailing_average', spentUsd, elapsedDays, days: r.days, trailingDays, trailingUsd, forecastUsd: spentUsd + (trailingUsd / trailingDays) * left };
}

/** What a forecast of the rows needs: the method, and for the trailing average its days and the ledger rows in them. */
export type RowForecast = { method: 'run_rate' } | { method: 'trailing_average'; trailingDays: number; trailing: readonly TokenLedgerEntry[] };

/**
 * One group of the financials: the range's totals and jobs, every token (`tokens`), its share of the range's cost, the
 * period before's cost and tokens, `change` (cost over the period before's, less 1; absent when that was none), its
 * cache read ratio and the period before's, and its forecast (not for `day` or `job`).
 */
export interface FinancialRow extends TokenTotals {
  key: string; jobs: number; tokens: number; share: number; previousCostUsd: number; previousTokens: number; change?: number;
  cacheReadRatio?: number; previousCacheReadRatio?: number; forecast?: Forecast;
}

function grouped(entries: readonly TokenLedgerEntry[], by: FinancialGroup, facts: FactsOf, pricing?: Pricing): Map<string, TokenLedgerEntry[]> {
  const out = new Map<string, TokenLedgerEntry[]>();
  for (const e of entries) { const k = groupKey(e, by, facts, pricing); out.set(k, [...(out.get(k) ?? []), e]) }
  return out;
}

/** The range's rows per group, the costliest first, then by key, each against the same group in the period before. */
export function financialRows(current: readonly TokenLedgerEntry[], previous: readonly TokenLedgerEntry[], by: FinancialGroup, facts: FactsOf, r: FinancialRange, now: Date, forecast: RowForecast = { method: 'run_rate' }, pricing?: Pricing): FinancialRow[] {
  const total = sumTokenUse(current, pricing).costUsd;
  const before = grouped(previous, by, facts, pricing);
  const trailing = forecast.method === 'trailing_average' ? grouped(forecast.trailing, by, facts, pricing) : undefined;
  const basis = (key: string): ForecastBasis => (forecast.method === 'trailing_average' ? { method: 'trailing_average', trailingDays: forecast.trailingDays, trailingUsd: sumTokenUse(trailing!.get(key) ?? [], pricing).costUsd } : forecast);
  return [...grouped(current, by, facts, pricing)].map(([key, rows]): FinancialRow => {
    const t = sumTokenUse(rows, pricing), p = sumTokenUse(before.get(key) ?? [], pricing);
    const ratio = cacheReadRatio(t), pRatio = cacheReadRatio(p);
    return {
      key, ...t, jobs: new Set(rows.flatMap((e) => (e.jobId ? [e.jobId] : []))).size, tokens: tokensOf(t), share: total > 0 ? t.costUsd / total : 0,
      previousCostUsd: p.costUsd, previousTokens: tokensOf(p), ...(p.costUsd > 0 ? { change: t.costUsd / p.costUsd - 1 } : {}),
      ...(ratio !== undefined ? { cacheReadRatio: ratio } : {}), ...(pRatio !== undefined ? { previousCacheReadRatio: pRatio } : {}),
      ...(by !== 'day' && by !== 'job' ? { forecast: forecastOf(basis(key), t.costUsd, r, now) } : {}),
    };
  }).sort((a, b) => b.costUsd - a.costUsd || a.key.localeCompare(b.key));
}

/** A group whose cache read ratio fell sharply against the period before (the settings' `cacheShift`), with why. */
export interface CacheShift { key: string; cacheReadRatio: number; previousCacheReadRatio: number; why: string }

const pct = (n: number): string => `${Math.round(n * 100)}%`;

export function cacheShifts(rows: readonly FinancialRow[], t: FinancialsSettings['cacheShift'] = DEFAULT_FINANCIALS_SETTINGS.cacheShift): CacheShift[] {
  return rows.flatMap((r) => {
    const now = r.cacheReadRatio, was = r.previousCacheReadRatio;
    if (now === undefined || was === undefined || was < t.minRatio || now > was * t.dropShare) return [];
    if (r.tokens < t.minTokens || r.previousTokens < t.minTokens) return [];
    return [{ key: r.key, cacheReadRatio: now, previousCacheReadRatio: was, why: `The cache answered ${pct(now)} of the input, against ${pct(was)} in the period before.` }];
  });
}

/** The spread of a set of costs: how many, their mean, median and worst decile (the 90th percentile, nearest rank). */
export interface Spread { count: number; meanUsd: number; medianUsd: number; worstDecileUsd: number }

export function spreadOf(costs: readonly number[]): Spread | undefined {
  if (costs.length === 0) return undefined;
  const s = [...costs].sort((a, b) => a - b);
  const mid = Math.floor(s.length / 2);
  const median = s.length % 2 ? s[mid]! : (s[mid - 1]! + s[mid]!) / 2;
  return { count: s.length, meanUsd: s.reduce((a, b) => a + b, 0) / s.length, medianUsd: median, worstDecileUsd: s[Math.max(0, Math.ceil(s.length * 0.9) - 1)]! };
}

/** A pull request merged in the range, and every ledger row of the jobs that worked on it: its cost is all of their work. */
export interface MergedWork { pullRequest: string; entries: readonly TokenLedgerEntry[] }

/** The unit cost of one group: the merged pull requests it took part in, their mean tokens and the spread of their cost. */
export interface UnitCost extends Spread { key: string; meanTokens: number }

/**
 * The unit cost of a merged pull request per group: each pull request's rows of that group summed, then spread over the
 * pull requests. `by` absent: one row, `all`, each pull request's whole cost.
 */
export function unitCosts(merged: readonly MergedWork[], facts: FactsOf, by?: FinancialGroup, pricing?: Pricing): UnitCost[] {
  const per = new Map<string, { costs: number[]; tokens: number }>();
  for (const pr of merged) {
    for (const [key, rows] of by ? grouped(pr.entries, by, facts, pricing) : new Map([['all', [...pr.entries]]])) {
      const t = sumTokenUse(rows, pricing), g = per.get(key) ?? { costs: [], tokens: 0 };
      g.costs.push(t.costUsd); g.tokens += tokensOf(t);
      per.set(key, g);
    }
  }
  return [...per].flatMap(([key, g]) => { const s = spreadOf(g.costs); return s ? [{ key, ...s, meanTokens: g.tokens / g.costs.length }] : [] })
    .sort((a, b) => b.meanUsd - a.meanUsd || a.key.localeCompare(b.key));
}

/**
 * A small job that ran on the strong tier (issue #2848; part 4: the sizes and the most tokens the settings name): its cost, what the cheap tier's model would have cost for the
 * same tokens at list price, and the saving; `cheapCostUsd` absent when that model has no known price.
 */
export interface OversizedJob { jobId: string; title?: string; repo?: string; kind?: string; costUsd: number; tokens: number; cheapModel: string; cheapCostUsd?: number; savingUsd?: number }

export function oversizedJobs(entries: readonly TokenLedgerEntry[], facts: FactsOf, cheapModel: string, o: FinancialsSettings['oversized'] = DEFAULT_FINANCIALS_SETTINGS.oversized, pricing?: Pricing): OversizedJob[] {
  const model = modelOfAlias(cheapModel);
  const out: OversizedJob[] = [];
  for (const [jobId, rows] of grouped(entries, 'job', facts)) {
    const f = facts(jobId);
    if (f?.tier !== 'strong' || !(o.sizes as readonly (string | undefined)[]).includes(f.size)) continue;
    const t = sumTokenUse(rows, pricing);
    if (o.maxTokens > 0 && tokensOf(t) > o.maxTokens) continue;
    const cheap = rows.reduce<number | undefined>((sum, e) => { const c = estimatedCostUsd(model, e, pricing, entryAt(e)); return sum === undefined || c === undefined ? undefined : sum + c }, 0);
    out.push({
      jobId, ...(f.title ? { title: f.title } : {}), ...(f.repo ? { repo: f.repo } : {}), ...(f.kind ? { kind: f.kind } : {}), costUsd: t.costUsd, tokens: tokensOf(t), cheapModel: model,
      ...(cheap !== undefined ? { cheapCostUsd: cheap, savingUsd: Math.max(0, t.costUsd - cheap) } : {}),
    });
  }
  return out.sort((a, b) => (b.savingUsd ?? 0) - (a.savingUsd ?? 0) || b.costUsd - a.costUsd).slice(0, FINANCIALS.oversizedRows);
}

/** The columns of the CSV export of a view's rows, in order. `equivalentUsd` and `billedUsd` (part 5): the row's `cost`, issue #3021. */
export const FINANCIAL_CSV_COLUMNS = ['key', 'jobs', 'tokens', 'input', 'output', 'cacheRead', 'cacheWrite', 'costUsd', 'costKnown', 'equivalentUsd', 'billedUsd', 'share', 'previousCostUsd', 'change', 'forecastUsd', 'cacheReadRatio'] as const;

const cell = (v: unknown): string => {
  const s = v === undefined ? '' : String(v);
  // A cell a spreadsheet would read as a formula is quoted as text.
  const safe = /^[=+\-@\t\r]/.test(s) && !/^-?\d/.test(s) ? `'${s}` : s;
  return /[",\n]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
};

/** A view's rows as CSV, one line per row, with a header line. */
export function financialCsv(rows: readonly FinancialRow[]): string {
  const value = (r: FinancialRow, c: (typeof FINANCIAL_CSV_COLUMNS)[number]): unknown => (c === 'forecastUsd' ? r.forecast?.forecastUsd : c === 'equivalentUsd' || c === 'billedUsd' ? r.cost[c] : r[c]);
  const lines = rows.map((r) => FINANCIAL_CSV_COLUMNS.map((c) => cell(value(r, c))).join(','));
  return `${[FINANCIAL_CSV_COLUMNS.join(','), ...lines].join('\n')}\n`;
}

/** The financials of a range as `GET /api/usage/financials` answers them; `jobs` only for a drill down (`key`). */
export interface FinancialsView {
  range: FinancialRange; by: string;
  total: TokenTotals & { tokens: number; previousCostUsd: number; change?: number; forecast: Forecast };
  /**
   * By caller or class (issue #3321): the supporting calls outside the ledger that the rows and `total` hold, apart. The
   * tiers, unit cost, oversized jobs, routing savings and work units read the ledger alone.
   */
  supportingCalls?: TokenTotals & { tokens: number };
  rows: FinancialRow[]; tiers: FinancialRow[]; unitCost: { all?: UnitCost; rows: UnitCost[] }; oversized: OversizedJob[]; cacheShifts: CacheShift[];
  /** Each cap of the token budget that is on, against what it counts now (part 3). */
  budgets: BudgetUse[];
  /** The routing savings (issue #3020 part 7): each routed job's cost against its frontier model's, shadow runs against what ran, the per-turn choices. */
  routing: import('./routing-savings.ts').RoutingSavings;
  /** The financials settings the view was read with (part 4): the default range, forecast method, thresholds, columns and decimals. */
  settings: FinancialsSettings;
  /** The subscription value (part 6): each subscription seat's month against its fee, idle and heavy seats, and the accounts billed by their tokens. */
  value: import('./financials-value.ts').FinancialsValue;
  /** The reasoning share (part 7): per model, the reasoning tokens over the output tokens of the usage events, against the period before, and the reasoning shifts. */
  reasoning: import('./financials-reasoning.ts').FinancialsReasoning;
  /** The work units (part 11): each unit the settings name, how many were done in the range, their cost and its spread. */
  workUnits: import('./financials-units.ts').WorkUnitCost[];
  jobs?: (TokenTotals & { jobId: string; title?: string; repo?: string; tokens: number })[];
}
