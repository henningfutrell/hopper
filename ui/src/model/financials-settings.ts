// The financials settings in Settings (issue #3022 part 4, design.md "Financials"), an admin's: what is set, in one
// sentence; the draft the form edits (numbers as text, shares in percent); and the change a save sends — only what differs,
// or why the draft is refused. Part 6: the idle and heavy seat thresholds; part 7, the reasoning shift thresholds; part 9,
// the currency and its rate per US dollar; part 11, the work units, as text. Pure.
import type { FinancialColumn, FinancialsSettings, FinancialsSettingsPatch } from './wire.ts';
import { unitsFromText, unitsToText } from './financials-units.ts';

type Size = FinancialsSettings['oversized']['sizes'][number];
export const RANGE_CHOICES = ['day', 'week', 'month'] as const satisfies readonly FinancialsSettings['defaultRange'][];
export const RANGE_WORDS: Record<FinancialsSettings['defaultRange'], string> = { day: 'today', week: 'the last 7 days', month: 'this month' };
export const FORECAST_CHOICES = ['run_rate', 'trailing_average'] as const satisfies readonly FinancialsSettings['forecast'][];
export const SIZE_CHOICES = ['small', 'large'] as const satisfies readonly Size[];
export const COLUMN_CHOICES = ['jobs', 'tokens', 'costUsd', 'billedUsd', 'share', 'change', 'forecast', 'cacheReadRatio'] as const satisfies readonly FinancialColumn[];

export function financialsSettingsSummary(s: FinancialsSettings): string {
  const how = s.forecast === 'run_rate' ? 'the run rate' : `the average of the last ${s.trailingDays} days`;
  const c = s.currency;
  const shows = (c.code === 'USD' && c.perUsd === 1) ? `${s.decimals} decimals` : `in ${c.code} at ${c.perUsd} per US dollar, with ${s.decimals} decimals`;
  return `Financials opens on ${RANGE_WORDS[s.defaultRange]} and forecasts by ${how}. Money shows ${shows}.`;
}

export interface FinancialsSettingsDraft {
  defaultRange: FinancialsSettings['defaultRange']; forecast: FinancialsSettings['forecast']; trailingDays: string; decimals: string;
  columns: FinancialColumn[]; oversizedSizes: Size[]; oversizedMaxTokens: string; cacheDropPercent: string; cacheMinPercent: string; cacheMinTokens: string;
  /** Part 6: the seat thresholds, in percent of the seat fee. */
  idleSeatPercent: string; heavySeatPercent: string;
  /** Part 7: the reasoning shift thresholds, the least share in percent. */
  reasoningRiseFactor: string; reasoningMinPercent: string; reasoningMinTokens: string;
  /** Part 9: the currency's code and how many of it one US dollar is. */
  currencyCode: string; currencyRate: string;
  /** Part 11: the work units, one a line (`name=outcome[:kind+kind]`). */
  workUnits: string;
}

const percentOf = (share: number): string => String(Math.round(share * 10_000) / 100);

export const financialsSettingsDraft = (s: FinancialsSettings): FinancialsSettingsDraft => ({
  defaultRange: s.defaultRange, forecast: s.forecast, trailingDays: String(s.trailingDays), decimals: String(s.decimals), columns: [...s.columns],
  oversizedSizes: [...s.oversized.sizes], oversizedMaxTokens: String(s.oversized.maxTokens),
  cacheDropPercent: percentOf(s.cacheShift.dropShare), cacheMinPercent: percentOf(s.cacheShift.minRatio), cacheMinTokens: String(s.cacheShift.minTokens),
  idleSeatPercent: percentOf(s.seats.idleValue), heavySeatPercent: percentOf(s.seats.heavyValue),
  reasoningRiseFactor: String(s.reasoningShift.riseFactor), reasoningMinPercent: percentOf(s.reasoningShift.minShare), reasoningMinTokens: String(s.reasoningShift.minTokens),
  currencyCode: s.currency.code, currencyRate: String(s.currency.perUsd), workUnits: unitsToText(s.workUnits),
});

class Refused extends Error {}
const whole = (text: string, lo: number, hi: number, what: string): number => {
  const n = Number(text.trim());
  if (text.trim() === '' || !Number.isInteger(n) || n < lo || n > hi) throw new Refused(`${what}: a whole number from ${lo}${hi < 1e12 ? ` to ${hi}` : ''}`);
  return n;
};
const share = (text: string, what: string): number => {
  const n = Number(text.trim());
  if (text.trim() === '' || !Number.isFinite(n) || n < 0 || n > 100) throw new Refused(`${what}: a percent from 0 to 100`);
  return n / 100;
};
const seatShare = (text: string, what: string): number => {
  const n = Number(text.trim());
  if (text.trim() === '' || !Number.isFinite(n) || n < 0 || n > 10_000) throw new Refused(`${what}: a percent of the seat fee from 0 to 10000`);
  return n / 100;
};
const factor = (text: string, what: string): number => {
  const n = Number(text.trim());
  if (text.trim() === '' || !Number.isFinite(n) || n < 1 || n > 100) throw new Refused(`${what}: a factor from 1 to 100`);
  return n;
};
/** A currency code in capitals; the daemon also checks that it is a known ISO 4217 code. */
const code = (text: string): string => {
  const c = text.trim().toUpperCase();
  if (!/^[A-Z]{3}$/.test(c)) throw new Refused('Currency: a three-letter code, such as EUR');
  return c;
};
const rate = (text: string): number => {
  const n = Number(text.trim());
  if (text.trim() === '' || !Number.isFinite(n) || n <= 0 || n > 1e6) throw new Refused('Currency rate: a number above 0, at most 1000000');
  return n;
};
const inOrder =<T extends string>(all: readonly T[], picked: readonly T[]): T[] => all.filter((x) => picked.includes(x));
const same = (a: readonly string[], b: readonly string[]): boolean => a.length === b.length && a.every((x, i) => x === b[i]);

/** The change a save sends: only what differs from the saved settings; undefined when nothing does. */
export function financialsSettingsPatch(s: FinancialsSettings, d: FinancialsSettingsDraft): { ok: true; patch: FinancialsSettingsPatch | undefined } | { ok: false; error: string } {
  try {
    const columns = inOrder(COLUMN_CHOICES, d.columns), sizes = inOrder(SIZE_CHOICES, d.oversizedSizes);
    if (columns.length === 0) throw new Refused('Columns: tick at least one column');
    if (sizes.length === 0) throw new Refused('Oversized jobs: tick at least one size');
    const to = {
      trailingDays: whole(d.trailingDays, 1, 90, 'Trailing days'), decimals: whole(d.decimals, 0, 4, 'Decimals'),
      maxTokens: whole(d.oversizedMaxTokens, 0, 1e12, 'Oversized jobs, most tokens'),
      dropShare: share(d.cacheDropPercent, 'Cache drop'), minRatio: share(d.cacheMinPercent, 'Cache read before'), minTokens: whole(d.cacheMinTokens, 0, 1e12, 'Cache shift, least tokens'),
      idleValue: seatShare(d.idleSeatPercent, 'Idle seat'), heavyValue: seatShare(d.heavySeatPercent, 'Heavy seat'),
      riseFactor: factor(d.reasoningRiseFactor, 'Reasoning shift'), minShare: share(d.reasoningMinPercent, 'Reasoning shift, least share'),
      reasoningMinTokens: whole(d.reasoningMinTokens, 0, 1e12, 'Reasoning shift, least tokens'),
      code: code(d.currencyCode), perUsd: rate(d.currencyRate),
    };
    if (to.idleValue > to.heavyValue) throw new Refused('Idle seat: at most the heavy seat percent');
    const units = unitsFromText(d.workUnits);
    if (!units.ok) throw new Refused(`Work units: ${units.error}`);
    const p: FinancialsSettingsPatch = {};
    if (d.defaultRange !== s.defaultRange) p.defaultRange = d.defaultRange;
    if (d.forecast !== s.forecast) p.forecast = d.forecast;
    if (to.trailingDays !== s.trailingDays) p.trailingDays = to.trailingDays;
    if (!same(columns, s.columns)) p.columns = columns;
    if (to.decimals !== s.decimals) p.decimals = to.decimals;
    const oversized: NonNullable<FinancialsSettingsPatch['oversized']> = {};
    if (!same(sizes, s.oversized.sizes)) oversized.sizes = sizes;
    if (to.maxTokens !== s.oversized.maxTokens) oversized.maxTokens = to.maxTokens;
    if (Object.keys(oversized).length > 0) p.oversized = oversized;
    const cacheShift: NonNullable<FinancialsSettingsPatch['cacheShift']> = {};
    if (to.dropShare !== s.cacheShift.dropShare) cacheShift.dropShare = to.dropShare;
    if (to.minRatio !== s.cacheShift.minRatio) cacheShift.minRatio = to.minRatio;
    if (to.minTokens !== s.cacheShift.minTokens) cacheShift.minTokens = to.minTokens;
    if (Object.keys(cacheShift).length > 0) p.cacheShift = cacheShift;
    const seats: NonNullable<FinancialsSettingsPatch['seats']> = {};
    if (to.idleValue !== s.seats.idleValue) seats.idleValue = to.idleValue;
    if (to.heavyValue !== s.seats.heavyValue) seats.heavyValue = to.heavyValue;
    if (Object.keys(seats).length > 0) p.seats = seats;
    const reasoningShift: NonNullable<FinancialsSettingsPatch['reasoningShift']> = {};
    if (to.riseFactor !== s.reasoningShift.riseFactor) reasoningShift.riseFactor = to.riseFactor;
    if (to.minShare !== s.reasoningShift.minShare) reasoningShift.minShare = to.minShare;
    if (to.reasoningMinTokens !== s.reasoningShift.minTokens) reasoningShift.minTokens = to.reasoningMinTokens;
    if (Object.keys(reasoningShift).length > 0) p.reasoningShift = reasoningShift;
    const currency: NonNullable<FinancialsSettingsPatch['currency']> = {}, was = s.currency;
    if (to.code !== was.code) currency.code = to.code;
    if (to.perUsd !== was.perUsd) currency.perUsd = to.perUsd;
    if (Object.keys(currency).length > 0) p.currency = currency;
    if (unitsToText(units.units) !== unitsToText(s.workUnits)) p.workUnits = units.units;
    return { ok: true, patch: Object.keys(p).length > 0 ? p : undefined };
  } catch (e) {
    if (e instanceof Refused) return { ok: false, error: e.message };
    throw e;
  }
}
