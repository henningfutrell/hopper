// Issue #3022 part 4: the financials settings in Settings, an admin's, and what the Financials view takes from them: the
// change a save sends (only what differs, or why the draft is refused), the trailing-average forecast with its inputs, in
// tokens, and the columns shown. Pure.
import { describe, expect, it } from 'vitest';
import { DEFAULT_FINANCIALS_SETTINGS } from '../../src/domain/financials-settings.ts';
import { forecastTitle, shownColumns, tokens } from '../../ui/src/model/financials.ts';
import { financialsSettingsDraft, financialsSettingsPatch, financialsSettingsSummary } from '../../ui/src/model/financials-settings.ts';

const S = DEFAULT_FINANCIALS_SETTINGS;

describe('the financials settings in Settings (issue #3022 part 4)', () => {
  it('says what is set', () => {
    expect(financialsSettingsSummary(S)).toBe('Financials opens on this month and forecasts the tokens by the run rate.');
    expect(financialsSettingsSummary({ ...S, defaultRange: 'week', forecast: 'trailing_average', trailingDays: 14 }))
      .toBe('Financials opens on the last 7 days and forecasts the tokens by the average of the last 14 days.');
  });

  it('sends only what changed, in percent where a share is asked, and refuses a bad value', () => {
    const d = financialsSettingsDraft(S);
    expect(d).toMatchObject({ trailingDays: '7', oversizedMaxTokens: '0', cacheDropPercent: '50', cacheMinPercent: '20', cacheMinTokens: '1000000' });
    expect(d).not.toHaveProperty('decimals');
    expect(financialsSettingsPatch(S, d)).toEqual({ ok: true, patch: undefined });
    expect(financialsSettingsPatch(S, { ...d, forecast: 'trailing_average', trailingDays: ' 14 ', cacheDropPercent: '25' }))
      .toEqual({ ok: true, patch: { forecast: 'trailing_average', trailingDays: 14, cacheShift: { dropShare: 0.25 } } });
    expect(financialsSettingsPatch(S, { ...d, columns: ['share', 'jobs'], oversizedSizes: ['small', 'large'], oversizedMaxTokens: '200000' }))
      .toEqual({ ok: true, patch: { columns: ['jobs', 'share'], oversized: { sizes: ['small', 'large'], maxTokens: 200_000 } } });
    expect(financialsSettingsPatch(S, { ...d, trailingDays: '0' })).toEqual({ ok: false, error: 'Trailing days: a whole number from 1 to 90' });
    expect(financialsSettingsPatch(S, { ...d, cacheDropPercent: '150' })).toEqual({ ok: false, error: 'Cache drop: a percent from 0 to 100' });
    expect(financialsSettingsPatch(S, { ...d, oversizedSizes: [] })).toEqual({ ok: false, error: 'Oversized jobs: tick at least one size' });
    // Part 7: the reasoning shift thresholds.
    expect(d).toMatchObject({ reasoningRiseFactor: '2', reasoningMinPercent: '10', reasoningMinTokens: '100000' });
    expect(financialsSettingsPatch(S, { ...d, reasoningRiseFactor: '3', reasoningMinPercent: '5' })).toEqual({ ok: true, patch: { reasoningShift: { riseFactor: 3, minShare: 0.05 } } });
    expect(financialsSettingsPatch(S, { ...d, reasoningRiseFactor: '0.5' })).toEqual({ ok: false, error: 'Reasoning shift: a factor from 1 to 100' });
    expect(financialsSettingsPatch(S, { ...d, reasoningMinTokens: 'many' })).toEqual({ ok: false, error: 'Reasoning shift, least tokens: a whole number from 0' });
  });

  it('words the trailing-average forecast in tokens, and keeps the columns in their order', () => {
    expect(tokens(1234)).toBe('1.2k tokens');
    expect(forecastTitle({ method: 'trailing_average', usedTokens: 21_000, elapsedDays: 10.5, days: 31, trailingDays: 7, trailingTokens: 14_000, forecastTokens: 62_000 }))
      .toBe('Trailing average: 14k tokens in the last 7 days, so 2.0k tokens a day for the 20.5 days left, on top of the 21k tokens used: 62k tokens by the end of the range.');
    expect(shownColumns(['cacheReadRatio', 'jobs']).map((c) => c.col)).toEqual(['jobs', 'cacheReadRatio']);
  });
});
