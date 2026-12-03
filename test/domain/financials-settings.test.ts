// The financials' settings (issue #3022 part 4): the default range, the forecast method (run rate or trailing average),
// the oversized-job and cache-shift thresholds, the columns and the rounding; a stored record read with its defaults.
// Pure.
import { describe, expect, it } from 'vitest';
import { cacheShifts, financialRange, financialRows, forecastOf, oversizedJobs, type FinancialJobFacts } from '../../src/domain/financials.ts';
import { DEFAULT_FINANCIALS_SETTINGS, financialsSettingsOf, financialsSettingsPatch, isCurrencyCode } from '../../src/domain/financials-settings.ts';
import type { TokenLedgerEntry } from '../../src/domain/token-usage.ts';

const NOW = new Date('2026-12-11T12:00:00.000Z');
const row = (jobId: string, at: string, o: Partial<TokenLedgerEntry> = {}): TokenLedgerEntry => ({
  jobId, session: `s-${jobId}-${at}`, model: 'claude-opus-5-5', readAt: at, last: at, turns: 1, input: 1000, output: 1000, cacheRead: 0, cacheWrite: 0, ...o,
});
const FACTS: Record<string, FinancialJobFacts> = {
  a: { repo: 'octo/shed', size: 'small', tier: 'strong' },
  b: { repo: 'octo/barn', size: 'large', tier: 'strong' },
};
const facts = (id: string): FinancialJobFacts | undefined => FACTS[id];

describe('the financials settings (issue #3022 part 4)', () => {
  it('has defaults, and reads a stored record with them, dropping what is not valid', () => {
    expect(DEFAULT_FINANCIALS_SETTINGS).toEqual({
      defaultRange: 'month', forecast: 'run_rate', trailingDays: 7, oversized: { sizes: ['small'], maxTokens: 0 },
      cacheShift: { dropShare: 0.5, minRatio: 0.2, minTokens: 1_000_000 },
      columns: ['jobs', 'tokens', 'costUsd', 'billedUsd', 'share', 'change', 'forecast', 'cacheReadRatio'], decimals: 2,
      seats: { idleValue: 0.5, heavyValue: 2 }, reasoningShift: { riseFactor: 2, minShare: 0.1, minTokens: 100_000 },
      currency: { code: 'USD', perUsd: 1 }, workUnits: [],
    });
    expect(financialsSettingsOf(undefined)).toEqual(DEFAULT_FINANCIALS_SETTINGS);
    expect(financialsSettingsOf({ defaultRange: 'week', forecast: 'trailing_average', trailingDays: 14, decimals: 0 }))
      .toEqual({ ...DEFAULT_FINANCIALS_SETTINGS, defaultRange: 'week', forecast: 'trailing_average', trailingDays: 14, decimals: 0 });
    // A value out of its bounds, or of an unknown kind, reads as the default.
    const bad = { defaultRange: 'year', forecast: 'guess', trailingDays: 0, decimals: 9, columns: ['jobs', 'nope'], oversized: { sizes: ['huge'], maxTokens: -1 } } as never;
    expect(financialsSettingsOf(bad)).toEqual({ ...DEFAULT_FINANCIALS_SETTINGS, columns: ['jobs'] });
  });

  it('reads the seat thresholds (part 6): a value out of bounds, or an idle value above the heavy one, as the defaults', () => {
    expect(financialsSettingsOf({ seats: { idleValue: 0.25, heavyValue: 3 } }).seats).toEqual({ idleValue: 0.25, heavyValue: 3 });
    expect(financialsSettingsOf({ seats: { idleValue: -1 } }).seats).toEqual({ idleValue: 0.5, heavyValue: 2 });
    expect(financialsSettingsOf({ seats: { idleValue: 5, heavyValue: 3 } }).seats).toEqual({ idleValue: 0.5, heavyValue: 2 });
    expect(financialsSettingsPatch(DEFAULT_FINANCIALS_SETTINGS, { seats: { heavyValue: 4 } }).seats).toEqual({ idleValue: 0.5, heavyValue: 4 });
  });

  it('reads the reasoning shift thresholds (part 7): a value out of bounds as its default', () => {
    expect(financialsSettingsOf({ reasoningShift: { riseFactor: 3, minShare: 0.2, minTokens: 5000 } }).reasoningShift).toEqual({ riseFactor: 3, minShare: 0.2, minTokens: 5000 });
    expect(financialsSettingsOf({ reasoningShift: { riseFactor: 0.5, minShare: 2, minTokens: -1 } }).reasoningShift).toEqual({ riseFactor: 2, minShare: 0.1, minTokens: 100_000 });
    expect(financialsSettingsPatch(DEFAULT_FINANCIALS_SETTINGS, { reasoningShift: { minShare: 0.3 } }).reasoningShift).toEqual({ riseFactor: 2, minShare: 0.3, minTokens: 100_000 });
  });

  it('reads the currency (part 9): a known code and a rate above 0, else US dollars', () => {
    expect(financialsSettingsOf({ currency: { code: 'EUR', perUsd: 0.92 } }).currency).toEqual({ code: 'EUR', perUsd: 0.92 });
    // A code that is not a known ISO 4217 code, in lower case, or a rate not above 0: US dollars, as a pair.
    for (const currency of [{ code: 'QQQ', perUsd: 2 }, { code: 'eur', perUsd: 0.9 }, { code: 'EUR', perUsd: 0 }, { code: 'EUR', perUsd: -1 }, { code: 'EUR' }]) {
      expect(financialsSettingsOf({ currency } as never).currency).toEqual({ code: 'USD', perUsd: 1 });
    }
    expect(isCurrencyCode('JPY')).toBe(true);
    expect(isCurrencyCode('QQQ')).toBe(false);
    expect(financialsSettingsPatch(financialsSettingsOf({ currency: { code: 'EUR', perUsd: 0.92 } }), { currency: { perUsd: 0.9 } }).currency).toEqual({ code: 'EUR', perUsd: 0.9 });
  });

  it('applies a patch: a field left out keeps its value, also in a nested object', () => {
    const from = financialsSettingsOf({ trailingDays: 10 });
    expect(financialsSettingsPatch(from, { forecast: 'trailing_average', cacheShift: { minTokens: 500 }, oversized: { sizes: ['large'] } }))
      .toEqual({ ...from, forecast: 'trailing_average', cacheShift: { dropShare: 0.5, minRatio: 0.2, minTokens: 500 }, oversized: { sizes: ['large'], maxTokens: 0 } });
  });

  it('forecasts by run rate or by the trailing average, with the inputs of each', () => {
    const month = financialRange('month', NOW)!;
    // 10.5 days gone of 31.
    expect(forecastOf({ method: 'run_rate' }, 21, month, NOW)).toEqual({ method: 'run_rate', spentUsd: 21, elapsedDays: 10.5, days: 31, forecastUsd: 62 });
    // $14 in the last 7 days: $2 a day for the 20.5 days left, on top of the $21 spent.
    expect(forecastOf({ method: 'trailing_average', trailingDays: 7, trailingUsd: 14 }, 21, month, NOW))
      .toEqual({ method: 'trailing_average', spentUsd: 21, elapsedDays: 10.5, days: 31, trailingDays: 7, trailingUsd: 14, forecastUsd: 62 });
    // A range that has ended forecasts what it spent.
    const past = financialRange('custom', NOW, { from: '2026-11-01', to: '2026-11-30' })!;
    expect(forecastOf({ method: 'trailing_average', trailingDays: 7, trailingUsd: 70 }, 30, past, NOW).forecastUsd).toBe(30);
  });

  it('gives each row a trailing-average forecast from the trailing days of its own group', () => {
    const month = financialRange('month', NOW)!;
    const current = [row('a', '2026-12-10T00:00:00.000Z'), row('b', '2026-12-02T00:00:00.000Z')];
    const trailing = current.filter((e) => e.last! >= '2026-12-04T12:00:00.000Z');
    const rows = financialRows(current, [], 'repo', facts, month, NOW, { method: 'trailing_average', trailingDays: 7, trailing });
    const shed = rows.find((r) => r.key === 'octo/shed')!, barn = rows.find((r) => r.key === 'octo/barn')!;
    expect(shed.forecast).toMatchObject({ method: 'trailing_average', trailingUsd: shed.costUsd });
    expect(shed.forecast!.forecastUsd).toBeCloseTo(shed.costUsd + (shed.costUsd / 7) * 20.5, 9);
    // No use in the trailing days: the forecast is what it spent.
    expect(barn.forecast).toMatchObject({ trailingUsd: 0, forecastUsd: barn.costUsd });
  });

  it('takes the oversized-job and cache-shift thresholds it is given', () => {
    const big = [row('a', '2026-12-10T00:00:00.000Z', { input: 400_000, output: 0 }), row('b', '2026-12-10T00:00:00.000Z', { input: 1000, output: 0 })];
    expect(oversizedJobs(big, facts, 'sonnet').map((j) => j.jobId)).toEqual(['a']);
    expect(oversizedJobs(big, facts, 'sonnet', { sizes: ['small', 'large'], maxTokens: 100_000 }).map((j) => j.jobId)).toEqual(['b']);
    const r = { key: 'octo/shed', tokens: 600, previousTokens: 600, cacheReadRatio: 0.3, previousCacheReadRatio: 0.5 } as never;
    expect(cacheShifts([r])).toEqual([]);
    expect(cacheShifts([r], { dropShare: 0.8, minRatio: 0.2, minTokens: 500 })).toMatchObject([{ key: 'octo/shed' }]);
  });
});
