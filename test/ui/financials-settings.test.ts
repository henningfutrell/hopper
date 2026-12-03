// Issue #3022 part 4: the financials settings in Settings, an admin's, and what the Financials view takes from them: the
// change a save sends (only what differs, or why the draft is refused), money rounded to the decimals, the trailing-average
// forecast with its inputs, and the columns shown. Pure.
import { describe, expect, it } from 'vitest';
import { DEFAULT_FINANCIALS_SETTINGS } from '../../src/domain/financials-settings.ts';
import { cost, currencyNote, forecastTitle, money, moneyOf, shownColumns } from '../../ui/src/model/financials.ts';
import { financialsSettingsDraft, financialsSettingsPatch, financialsSettingsSummary } from '../../ui/src/model/financials-settings.ts';

const S = DEFAULT_FINANCIALS_SETTINGS;

describe('the financials settings in Settings (issue #3022 part 4)', () => {
  it('says what is set', () => {
    expect(financialsSettingsSummary(S)).toBe('Financials opens on this month and forecasts by the run rate. Money shows 2 decimals.');
    expect(financialsSettingsSummary({ ...S, defaultRange: 'week', forecast: 'trailing_average', trailingDays: 14, decimals: 0 }))
      .toBe('Financials opens on the last 7 days and forecasts by the average of the last 14 days. Money shows 0 decimals.');
  });

  it('sends only what changed, in percent where a share is asked, and refuses a bad value', () => {
    const d = financialsSettingsDraft(S);
    expect(d).toMatchObject({ trailingDays: '7', decimals: '2', oversizedMaxTokens: '0', cacheDropPercent: '50', cacheMinPercent: '20', cacheMinTokens: '1000000' });
    expect(financialsSettingsPatch(S, d)).toEqual({ ok: true, patch: undefined });
    expect(financialsSettingsPatch(S, { ...d, forecast: 'trailing_average', trailingDays: ' 14 ', cacheDropPercent: '25' }))
      .toEqual({ ok: true, patch: { forecast: 'trailing_average', trailingDays: 14, cacheShift: { dropShare: 0.25 } } });
    expect(financialsSettingsPatch(S, { ...d, columns: ['costUsd', 'jobs'], oversizedSizes: ['small', 'large'], oversizedMaxTokens: '200000' }))
      .toEqual({ ok: true, patch: { columns: ['jobs', 'costUsd'], oversized: { sizes: ['small', 'large'], maxTokens: 200_000 } } });
    expect(financialsSettingsPatch(S, { ...d, trailingDays: '0' })).toEqual({ ok: false, error: 'Trailing days: a whole number from 1 to 90' });
    expect(financialsSettingsPatch(S, { ...d, decimals: '5' })).toEqual({ ok: false, error: 'Decimals: a whole number from 0 to 4' });
    expect(financialsSettingsPatch(S, { ...d, cacheDropPercent: '150' })).toEqual({ ok: false, error: 'Cache drop: a percent from 0 to 100' });
    expect(financialsSettingsPatch(S, { ...d, oversizedSizes: [] })).toEqual({ ok: false, error: 'Oversized jobs: tick at least one size' });
    // Part 6: the seat thresholds, in percent of the seat fee.
    expect(d).toMatchObject({ idleSeatPercent: '50', heavySeatPercent: '200' });
    expect(financialsSettingsPatch(S, { ...d, idleSeatPercent: '25' })).toEqual({ ok: true, patch: { seats: { idleValue: 0.25 } } });
    expect(financialsSettingsPatch(S, { ...d, idleSeatPercent: '300' })).toEqual({ ok: false, error: 'Idle seat: at most the heavy seat percent' });
    expect(financialsSettingsPatch(S, { ...d, heavySeatPercent: '-1' })).toEqual({ ok: false, error: 'Heavy seat: a percent of the seat fee from 0 to 10000' });
    // Part 7: the reasoning shift thresholds.
    expect(d).toMatchObject({ reasoningRiseFactor: '2', reasoningMinPercent: '10', reasoningMinTokens: '100000' });
    expect(financialsSettingsPatch(S, { ...d, reasoningRiseFactor: '3', reasoningMinPercent: '5' })).toEqual({ ok: true, patch: { reasoningShift: { riseFactor: 3, minShare: 0.05 } } });
    expect(financialsSettingsPatch(S, { ...d, reasoningRiseFactor: '0.5' })).toEqual({ ok: false, error: 'Reasoning shift: a factor from 1 to 100' });
    expect(financialsSettingsPatch(S, { ...d, reasoningMinTokens: 'many' })).toEqual({ ok: false, error: 'Reasoning shift, least tokens: a whole number from 0' });
    // Part 9: the currency, its code in capitals.
    expect(d).toMatchObject({ currencyCode: 'USD', currencyRate: '1' });
    expect(financialsSettingsPatch(S, { ...d, currencyCode: ' eur ', currencyRate: '0.92' })).toEqual({ ok: true, patch: { currency: { code: 'EUR', perUsd: 0.92 } } });
    expect(financialsSettingsPatch(S, { ...d, currencyRate: '1.5' })).toEqual({ ok: true, patch: { currency: { perUsd: 1.5 } } });
    expect(financialsSettingsPatch(S, { ...d, currencyCode: 'euro' })).toEqual({ ok: false, error: 'Currency: a three-letter code, such as EUR' });
    expect(financialsSettingsPatch(S, { ...d, currencyRate: '0' })).toEqual({ ok: false, error: 'Currency rate: a number above 0, at most 1000000' });
  });

  it('shows money in the currency at its rate (part 9), and says so', () => {
    const eur = { decimals: 2, code: 'EUR', perUsd: 0.5 };
    expect([money(10, eur), money(1234.5, { decimals: 0, code: 'JPY', perUsd: 1 }), money(1.2346, { decimals: 2, code: 'USD', perUsd: 1 })]).toEqual(['€5.00', '¥1,235', '$1.23']);
    expect(cost({ costUsd: 10, costKnown: false }, eur)).toBe('~€5.00');
    expect(moneyOf({ settings: { ...S, decimals: 3, currency: { code: 'EUR', perUsd: 0.5 } } })).toEqual({ decimals: 3, code: 'EUR', perUsd: 0.5 });
    // A daemon before part 9 (or part 4) names no currency: US dollars.
    expect(moneyOf({ settings: { decimals: 1 } })).toEqual({ decimals: 1, code: 'USD', perUsd: 1 });
    expect(moneyOf({})).toEqual({ decimals: 2, code: 'USD', perUsd: 1 });
    expect(currencyNote({ decimals: 2, code: 'USD', perUsd: 1 })).toBeUndefined();
    expect(currencyNote(eur)).toBe('Money shows in EUR at 0.5 per US dollar, the rate set in Settings, Financials. The API and the exports answer US dollars.');
    expect(financialsSettingsSummary({ ...S, currency: { code: 'EUR', perUsd: 0.92 } }))
      .toBe('Financials opens on this month and forecasts by the run rate. Money shows in EUR at 0.92 per US dollar, with 2 decimals.');
  });

  it('rounds money to the decimals, words the trailing-average forecast, and keeps the columns in their order', () => {
    expect([money(1.2346), money(1.2346, 0), money(1.2346, 3)]).toEqual(['$1.23', '$1', '$1.235']);
    expect(forecastTitle({ method: 'trailing_average', spentUsd: 21, elapsedDays: 10.5, days: 31, trailingDays: 7, trailingUsd: 14, forecastUsd: 62 }))
      .toBe('Trailing average: $14.00 in the last 7 days, so $2.00 a day for the 20.5 days left, on top of the $21.00 spent: $62.00 by the end of the range.');
    expect(shownColumns(['cacheReadRatio', 'jobs']).map((c) => c.col)).toEqual(['jobs', 'cacheReadRatio']);
  });
});
