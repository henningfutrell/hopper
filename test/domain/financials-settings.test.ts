// The financials' settings (issue #3022 part 4): the default range, the forecast method (run rate or trailing average),
// the oversized-job and cache-shift thresholds and the columns; a stored record read with its defaults. Pure.
import { describe, expect, it } from 'vitest';
import { cacheShifts, financialRange, financialRows, oversizedJobs, type FinancialJobFacts } from '../../src/domain/financials.ts';
import { DEFAULT_FINANCIALS_SETTINGS, financialsSettingsOf, financialsSettingsPatch } from '../../src/domain/financials-settings.ts';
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
      columns: ['jobs', 'tokens', 'share', 'change', 'forecast', 'cacheReadRatio'],
      reasoningShift: { riseFactor: 2, minShare: 0.1, minTokens: 100_000 }, workUnits: [],
    });
    expect(financialsSettingsOf(undefined)).toEqual(DEFAULT_FINANCIALS_SETTINGS);
    expect(financialsSettingsOf({ defaultRange: 'week', forecast: 'trailing_average', trailingDays: 14 }))
      .toEqual({ ...DEFAULT_FINANCIALS_SETTINGS, defaultRange: 'week', forecast: 'trailing_average', trailingDays: 14 });
    // A value out of its bounds, or of an unknown kind, reads as the default.
    const bad = { defaultRange: 'year', forecast: 'guess', trailingDays: 0, columns: ['jobs', 'nope'], oversized: { sizes: ['huge'], maxTokens: -1 } } as never;
    expect(financialsSettingsOf(bad)).toEqual({ ...DEFAULT_FINANCIALS_SETTINGS, columns: ['jobs'] });
  });

  it('reads a record stored before the hopper kept no price: its money fields and cost columns are passed over', () => {
    const old = { decimals: 3, seats: { idleValue: 0.2, heavyValue: 3 }, currency: { code: 'EUR', perUsd: 0.9 }, columns: ['jobs', 'costUsd', 'billedUsd', 'tokens'] } as never;
    expect(financialsSettingsOf(old)).toEqual({ ...DEFAULT_FINANCIALS_SETTINGS, columns: ['jobs', 'tokens'] });
    expect(financialsSettingsOf({ columns: ['costUsd'] } as never).columns).toEqual(DEFAULT_FINANCIALS_SETTINGS.columns);
  });

  it('reads the reasoning shift thresholds (part 7): a value out of bounds as its default', () => {
    expect(financialsSettingsOf({ reasoningShift: { riseFactor: 3, minShare: 0.2, minTokens: 5000 } }).reasoningShift).toEqual({ riseFactor: 3, minShare: 0.2, minTokens: 5000 });
    expect(financialsSettingsOf({ reasoningShift: { riseFactor: 0.5, minShare: 2, minTokens: -1 } }).reasoningShift).toEqual({ riseFactor: 2, minShare: 0.1, minTokens: 100_000 });
    expect(financialsSettingsPatch(DEFAULT_FINANCIALS_SETTINGS, { reasoningShift: { minShare: 0.3 } }).reasoningShift).toEqual({ riseFactor: 2, minShare: 0.3, minTokens: 100_000 });
  });

  it('applies a patch: a field left out keeps its value, also in a nested object', () => {
    const from = financialsSettingsOf({ trailingDays: 10 });
    expect(financialsSettingsPatch(from, { forecast: 'trailing_average', cacheShift: { minTokens: 500 }, oversized: { sizes: ['large'] } }))
      .toEqual({ ...from, forecast: 'trailing_average', cacheShift: { dropShare: 0.5, minRatio: 0.2, minTokens: 500 }, oversized: { sizes: ['large'], maxTokens: 0 } });
  });

  it('gives each row a trailing-average forecast from the trailing days of its own group', () => {
    const month = financialRange('month', NOW)!;
    const current = [row('a', '2026-12-10T00:00:00.000Z'), row('b', '2026-12-02T00:00:00.000Z')];
    const trailing = current.filter((e) => e.last! >= '2026-12-04T12:00:00.000Z');
    const rows = financialRows(current, [], 'repo', facts, month, NOW, { method: 'trailing_average', trailingDays: 7, trailing });
    const shed = rows.find((r) => r.key === 'octo/shed')!, barn = rows.find((r) => r.key === 'octo/barn')!;
    expect(shed.forecast).toMatchObject({ method: 'trailing_average', trailingTokens: 2000 });
    expect(shed.forecast!.forecastTokens).toBeCloseTo(2000 + (2000 / 7) * 20.5, 9);
    // No use in the trailing days: the forecast is what it used.
    expect(barn.forecast).toMatchObject({ trailingTokens: 0, forecastTokens: 2000 });
  });

  it('takes the oversized-job and cache-shift thresholds it is given', () => {
    const big = [row('a', '2026-12-10T00:00:00.000Z', { input: 400_000, output: 0 }), row('b', '2026-12-10T00:00:00.000Z', { input: 1000, output: 0 })];
    expect(oversizedJobs(big, facts).map((j) => j.jobId)).toEqual(['a']);
    expect(oversizedJobs(big, facts, { sizes: ['small', 'large'], maxTokens: 100_000 }).map((j) => j.jobId)).toEqual(['b']);
    const r = { key: 'octo/shed', tokens: 600, previousTokens: 600, cacheReadRatio: 0.3, previousCacheReadRatio: 0.5 } as never;
    expect(cacheShifts([r])).toEqual([]);
    expect(cacheShifts([r], { dropShare: 0.8, minRatio: 0.2, minTokens: 500 })).toMatchObject([{ key: 'octo/shed' }]);
  });
});
