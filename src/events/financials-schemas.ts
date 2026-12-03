// The financials' events (issue #3022 part 4, design.md "Financials"): an admin's change of the financials settings. Part
// of EVENT_SCHEMAS (schemas.ts), with their docs (docs.ts) and examples (examples.ts).
import { z } from 'zod';
import { DEFAULT_FINANCIALS_SETTINGS, FINANCIAL_COLUMNS, FINANCIAL_DEFAULT_RANGES, FORECAST_METHODS } from '../domain/financials-settings.ts';
import { WORK_OUTCOMES } from '../domain/financials-units.ts';
import { WORK_KINDS, WORK_SIZES } from '../domain/model-routing.ts';

const strict = z.strictObject;
const settings = strict({
  defaultRange: z.enum(FINANCIAL_DEFAULT_RANGES), forecast: z.enum(FORECAST_METHODS), trailingDays: z.number().int(),
  oversized: strict({ sizes: z.array(z.enum(WORK_SIZES)), maxTokens: z.number().int() }),
  cacheShift: strict({ dropShare: z.number(), minRatio: z.number(), minTokens: z.number().int() }),
  columns: z.array(z.enum(FINANCIAL_COLUMNS)), decimals: z.number().int(),
  // Part 6; absent in a change recorded before it.
  seats: strict({ idleValue: z.number(), heavyValue: z.number() }).optional(),
  // Part 7; absent in a change recorded before it.
  reasoningShift: strict({ riseFactor: z.number(), minShare: z.number(), minTokens: z.number().int() }).optional(),
  // Part 9; absent in a change recorded before it.
  currency: strict({ code: z.string(), perUsd: z.number() }).optional(),
  // Part 11; absent in a change recorded before it.
  workUnits: z.array(strict({ name: z.string(), outcome: z.enum(WORK_OUTCOMES), kinds: z.array(z.enum(WORK_KINDS)) })).optional(),
});

export const FINANCIALS_EVENT_SCHEMAS = {
  'financials.settings_changed': strict({ from: settings, to: settings, by: z.string() }),
} as const;

export const FINANCIALS_EVENT_DOCS = {
  'financials.settings_changed': 'An admin changed the financials settings (issue #3022 part 4), from Settings, the API or `hopper usage financials settings set`: the default range, the forecast method, the oversized-job and cache-shift thresholds, the columns, the decimals, (part 6) the idle and heavy seat thresholds or (part 7) the reasoning shift thresholds or (part 9) the currency of the view and its rate or (part 11) the work units the view costs (a pull request merged, a job finished, an issue closed, maybe of some kinds of work). Applies from the next read of the financials.',
} as const;

export const FINANCIALS_EVENT_EXAMPLES = {
  'financials.settings_changed': { from: DEFAULT_FINANCIALS_SETTINGS, to: { ...DEFAULT_FINANCIALS_SETTINGS, forecast: 'trailing_average', trailingDays: 14 }, by: 'Pat' },
};
