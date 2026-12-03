// The financials' settings (issue #3022 part 4, design.md "Financials"): the knobs of the Financials view, a user's settings
// record `financials`, an admin's to change. The range the view opens on when a query names none; the forecast method — the
// run rate, or the average of the trailing days —; when a job counts as oversized (the sizes of work, and at most so many
// tokens); when a drop of the cache read ratio counts as a cache shift; the columns the view shows; the decimals money shows
// with; part 6, when a subscription seat counts as idle or heavy; part 7, when a rise of the reasoning share counts as a
// reasoning shift. A stored record is read with these defaults, a value not valid read as its default. Pure.
import { WORK_SIZES, type WorkSize } from './model-routing.ts';
import type { SeatThresholds } from './financials-value.ts';
import type { ReasoningShiftThresholds } from './financials-reasoning.ts';

export const FINANCIAL_DEFAULT_RANGES = ['day', 'week', 'month'] as const;
export const FORECAST_METHODS = ['run_rate', 'trailing_average'] as const;
export type ForecastMethod = (typeof FORECAST_METHODS)[number];
/** The columns of the rows the Financials view can show, in their order. */
/** `costUsd`: the list-price equivalent; `billedUsd` (part 5): the part billed by tokens (issue #3021). */
export const FINANCIAL_COLUMNS = ['jobs', 'tokens', 'costUsd', 'billedUsd', 'share', 'change', 'forecast', 'cacheReadRatio'] as const;
export type FinancialColumn = (typeof FINANCIAL_COLUMNS)[number];

/** The bounds of each number. */
export const FINANCIALS_BOUNDS = { trailingDays: [1, 90], decimals: [0, 4], maxTokens: [0, 1e12], minTokens: [0, 1e12], seatValue: [0, 100], riseFactor: [1, 100] } as const;

export interface FinancialsSettings {
  defaultRange: (typeof FINANCIAL_DEFAULT_RANGES)[number];
  forecast: ForecastMethod;
  /** The days the trailing average counts, up to now. */
  trailingDays: number;
  /** A job is oversized when it ran on the strong tier, its work is of one of `sizes`, and (with `maxTokens` above 0) it used at most that many tokens. */
  oversized: { sizes: WorkSize[]; maxTokens: number };
  /** A cache shift: the cache read ratio fell to at most `dropShare` of the period before's, which was at least `minRatio`, over at least `minTokens` in each period. */
  cacheShift: { dropShare: number; minRatio: number; minTokens: number };
  columns: FinancialColumn[];
  decimals: number;
  /** Part 6: a subscription seat is idle under `idleValue` of its fee at the month's pace, heavy at `heavyValue` or more. */
  seats: SeatThresholds;
  /** Part 7: a reasoning shift, the reasoning share rose to at least `riseFactor` times the share before, to at least `minShare`, over at least `minTokens` output tokens in each period. */
  reasoningShift: ReasoningShiftThresholds;
}

export const DEFAULT_FINANCIALS_SETTINGS: FinancialsSettings = {
  defaultRange: 'month', forecast: 'run_rate', trailingDays: 7, oversized: { sizes: ['small'], maxTokens: 0 },
  cacheShift: { dropShare: 0.5, minRatio: 0.2, minTokens: 1_000_000 },
  columns: [...FINANCIAL_COLUMNS], decimals: 2, seats: { idleValue: 0.5, heavyValue: 2 },
  reasoningShift: { riseFactor: 2, minShare: 0.1, minTokens: 100_000 },
};

/** A change: any field; in `oversized`, `cacheShift`, `seats` and `reasoningShift`, any of theirs. One left out keeps its value. */
export type FinancialsSettingsPatch = Partial<Omit<FinancialsSettings, 'oversized' | 'cacheShift' | 'seats' | 'reasoningShift'>> & {
  oversized?: Partial<FinancialsSettings['oversized']>; cacheShift?: Partial<FinancialsSettings['cacheShift']>; seats?: Partial<SeatThresholds>; reasoningShift?: Partial<ReasoningShiftThresholds>;
};

const oneOf = <T extends string>(all: readonly T[], v: unknown, d: T): T => (all.includes(v as T) ? v as T : d);
const int = (v: unknown, [lo, hi]: readonly [number, number], d: number): number => (Number.isInteger(v) && (v as number) >= lo && (v as number) <= hi ? v as number : d);
const share = (v: unknown, d: number): number => (typeof v === 'number' && v >= 0 && v <= 1 ? v : d);
const num = (v: unknown, [lo, hi]: readonly [number, number], d: number): number => (typeof v === 'number' && Number.isFinite(v) && v >= lo && v <= hi ? v : d);
const subset = <T extends string>(all: readonly T[], v: unknown, d: T[]): T[] => {
  if (!Array.isArray(v)) return d;
  const kept = all.filter((x) => v.includes(x));
  return kept.length > 0 ? kept : d;
};

/** A stored record with its defaults: each value not valid reads as its default. */
export function financialsSettingsOf(stored: FinancialsSettingsPatch | undefined): FinancialsSettings {
  const d = DEFAULT_FINANCIALS_SETTINGS, s = stored ?? {}, B = FINANCIALS_BOUNDS;
  return {
    defaultRange: oneOf(FINANCIAL_DEFAULT_RANGES, s.defaultRange, d.defaultRange),
    forecast: oneOf(FORECAST_METHODS, s.forecast, d.forecast),
    trailingDays: int(s.trailingDays, B.trailingDays, d.trailingDays),
    oversized: { sizes: subset(WORK_SIZES, s.oversized?.sizes, d.oversized.sizes), maxTokens: int(s.oversized?.maxTokens, B.maxTokens, d.oversized.maxTokens) },
    cacheShift: {
      dropShare: share(s.cacheShift?.dropShare, d.cacheShift.dropShare), minRatio: share(s.cacheShift?.minRatio, d.cacheShift.minRatio),
      minTokens: int(s.cacheShift?.minTokens, B.minTokens, d.cacheShift.minTokens),
    },
    columns: subset(FINANCIAL_COLUMNS, s.columns, d.columns),
    decimals: int(s.decimals, B.decimals, d.decimals),
    seats: seatsOf(s.seats),
    reasoningShift: {
      riseFactor: num(s.reasoningShift?.riseFactor, B.riseFactor, d.reasoningShift.riseFactor), minShare: share(s.reasoningShift?.minShare, d.reasoningShift.minShare),
      minTokens: int(s.reasoningShift?.minTokens, B.minTokens, d.reasoningShift.minTokens),
    },
  };
}

/** The seat thresholds; an idle value above the heavy value reads as the defaults. */
function seatsOf(s: Partial<SeatThresholds> | undefined): SeatThresholds {
  const d = DEFAULT_FINANCIALS_SETTINGS.seats, B = FINANCIALS_BOUNDS.seatValue;
  const idleValue = num(s?.idleValue, B, d.idleValue), heavyValue = num(s?.heavyValue, B, d.heavyValue);
  return idleValue <= heavyValue ? { idleValue, heavyValue } : { ...d };
}

/** The settings with a change applied; a field left out keeps its value, also inside `oversized`, `cacheShift`, `seats` and `reasoningShift`. */
export function financialsSettingsPatch(from: FinancialsSettings, p: FinancialsSettingsPatch): FinancialsSettings {
  const defined = <T extends object>(o: T | undefined): Partial<T> => Object.fromEntries(Object.entries(o ?? {}).filter(([, v]) => v !== undefined)) as Partial<T>;
  const { oversized, cacheShift, seats, reasoningShift, ...rest } = p;
  return financialsSettingsOf({
    ...from, ...defined(rest), oversized: { ...from.oversized, ...defined(oversized) }, cacheShift: { ...from.cacheShift, ...defined(cacheShift) }, seats: { ...from.seats, ...defined(seats) },
    reasoningShift: { ...from.reasoningShift, ...defined(reasoningShift) },
  });
}
