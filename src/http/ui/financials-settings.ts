// The financials settings (issue #3022 part 4, design.md "Financials"): the default range of the Financials view, its
// forecast method, the oversized-job and cache-shift thresholds, the columns and the decimals; part 6, the idle and heavy seat thresholds; part 7, the reasoning shift thresholds; part 9, the currency; part 11, the work units. Read at
// GET /api/financials-settings; an admin changes any of them (POST /ui/api/financials-settings, `financials.settings_changed`).
// Read at each GET /api/usage/financials, so a change applies without a restart. `hopper usage financials settings` calls them.
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import {
  FINANCIAL_COLUMNS, FINANCIAL_DEFAULT_RANGES, FINANCIALS_BOUNDS, financialsSettingsOf, financialsSettingsPatch, FORECAST_METHODS, isCurrencyCode, type FinancialsSettings,
} from '../../domain/financials-settings.ts';
import { WORK_OUTCOMES, WORK_UNIT_NAME, WORK_UNITS_MAX } from '../../domain/financials-units.ts';
import { WORK_KINDS, WORK_SIZES } from '../../domain/model-routing.ts';
import { HttpError, parseWith } from '../errors.ts';
import type { Operation } from '../openapi-operation.ts';
import { signedInOf, type TenantParts } from '../tenants.ts';
import { personOf } from './sessions.ts';

type Guard = { onRequest: (req: FastifyRequest, reply: FastifyReply) => Promise<unknown> };

const B = FINANCIALS_BOUNDS;
const int = ([lo, hi]: readonly [number, number]) => z.number().int().min(lo).max(hi);
const share = z.number().min(0).max(1);
const seatValue = z.number().min(B.seatValue[0]).max(B.seatValue[1]);
const riseFactor = z.number().min(B.riseFactor[0]).max(B.riseFactor[1]);
const workUnit = z.strictObject({ name: z.string().trim().regex(WORK_UNIT_NAME, { message: '1 to 40 letters, digits, spaces and . _ ( ) / -' }), outcome: z.enum(WORK_OUTCOMES), kinds: z.array(z.enum(WORK_KINDS)).max(WORK_KINDS.length).default([]) });
const set = <T extends string>(all: readonly [T, ...T[]]) => z.array(z.enum(all)).min(1).max(all.length).refine((v) => new Set(v).size === v.length, { message: 'each value once' });

/** Any of the settings; in `oversized`, `cacheShift`, `seats`, `reasoningShift` and `currency`, any of theirs. One left out keeps its value. */
export const financialsSettingsBody = z.strictObject({
  defaultRange: z.enum(FINANCIAL_DEFAULT_RANGES).optional(),
  forecast: z.enum(FORECAST_METHODS).optional(),
  trailingDays: int(B.trailingDays).optional(),
  oversized: z.strictObject({ sizes: set(WORK_SIZES).optional(), maxTokens: int(B.maxTokens).optional() }).optional(),
  cacheShift: z.strictObject({ dropShare: share.optional(), minRatio: share.optional(), minTokens: int(B.minTokens).optional() }).optional(),
  columns: set(FINANCIAL_COLUMNS).optional(),
  decimals: int(B.decimals).optional(),
  seats: z.strictObject({ idleValue: seatValue.optional(), heavyValue: seatValue.optional() }).optional(),
  reasoningShift: z.strictObject({ riseFactor: riseFactor.optional(), minShare: share.optional(), minTokens: int(B.minTokens).optional() }).optional(),
  currency: z.strictObject({
    code: z.string().refine(isCurrencyCode, { message: 'an ISO 4217 currency code in capitals, such as EUR' }).optional(),
    perUsd: z.number().gt(B.perUsd[0]).max(B.perUsd[1]).optional(),
  }).optional(),
  workUnits: z.array(workUnit).max(WORK_UNITS_MAX).refine((v) => new Set(v.map((u) => u.name.toLowerCase())).size === v.length, { message: 'each work unit name once' }).optional(),
}).refine((b) => Object.values(b).some((v) => v !== undefined), { message: 'name one of defaultRange, forecast, trailingDays, oversized, cacheShift, columns, decimals, seats, reasoningShift, currency, workUnits' });

export const FINANCIALS_SETTINGS_OPERATIONS: Operation[] = [
  { method: 'get', path: '/api/financials-settings', tag: 'Machines and usage', summary: 'The financials settings', description: 'Issue #3022 part 4: the knobs of the financials (`GET /api/usage/financials`, the Financials view). `defaultRange`: the range a query that names none reads (`day`, `week`, `month`; default `month`). `forecast`: `run_rate` (default: the spend so far over the days gone, times the range\'s days) or `trailing_average` (the spend so far, and the average day of the last `trailingDays`, 1 to 90, default 7, for each day left). `oversized`: a job on the strong tier counts as oversized when its work is of one of `sizes` (`small`, `large`; default `small`) and, with `maxTokens` above 0, it used at most that many tokens (default 0: any). `cacheShift`: a row\'s cache read ratio fell to at most `dropShare` of the period before\'s (default 0.5), which was at least `minRatio` (default 0.2), over at least `minTokens` in each period (default 1M). `columns`: the columns of the rows the view shows, in their order (default all: `jobs`, `tokens`, `costUsd`, `share`, `change`, `forecast`, `cacheReadRatio`); the API and the CSV answer every column. `decimals`: the decimals money shows with in the view (0 to 4, default 2); the API and the CSV answer full numbers. `seats` (part 6): a subscription seat is idle when its list-price equivalent over its seat fee at the month\'s pace is under `idleValue` (default 0.5), heavy at `heavyValue` or more (default 2); 0 to 100, `idleValue` at most `heavyValue`. `reasoningShift` (part 7): a model\'s reasoning share (its usage events\' reasoning tokens over their output tokens) counts as a reasoning shift when it rose to at least `riseFactor` times the period before\'s (1 to 100, default 2), to at least `minShare` (default 0.1), over at least `minTokens` output tokens in each period (default 100k). `currency` (part 9): the currency the view shows money in, `code` (an ISO 4217 code in capitals, default `USD`) at `perUsd` of it to one US dollar (above 0, at most 1M, default 1), a rate the admin sets; `GET /api/usage/financials`, its CSV and the CLI still answer US dollars. `workUnits` (part 11): the units of work the view costs, at most 10, none by default: each `{ name, outcome, kinds }` — `name` 1 to 40 letters, digits, spaces and `. _ ( ) / -`, once each whatever its case; `outcome` `pull_request_merged` (a job\'s pull request merged), `job_finished` (a job finished) or `issue_closed` (a work item\'s issue closed); `kinds` the work kinds (`code`, `research`, `proposal`, `tend`) one of the jobs that did it must be of, none: any.', returns: '`FinancialsSettings`' },
  { method: 'post', path: '/ui/api/financials-settings', tag: 'Machines and usage', summary: 'Change the financials settings', description: 'Any of the settings; in `oversized`, `cacheShift`, `seats`, `reasoningShift` and `currency`, any of theirs; one left out keeps its value; `workUnits` replaces the whole list (`[]`: none) (`financials.settings_changed`). Applies from the next read, without a restart. 400: a bad value (a currency code that is not known, a rate not above 0), an idle seat value above the heavy one, a work unit name twice, or nothing named.', role: 'admin', body: financialsSettingsBody, returns: '`FinancialsSettings`', errors: [400] },
];

export const financialsSettingsView = (t: Pick<TenantParts, 'store'>): FinancialsSettings => financialsSettingsOf(t.store.settings.getFinancials());

export function registerFinancialsSettingsRoutes(app: FastifyInstance, o: { admin: Guard; tenant: (req: FastifyRequest) => TenantParts }): void {
  app.get('/api/financials-settings', async (req) => financialsSettingsView(o.tenant(req)));
  app.post('/ui/api/financials-settings', o.admin, async (req) => {
    const s = signedInOf(req);
    if (!s) throw new HttpError(401, 'sign in to change the financials settings');
    const patch = parseWith(financialsSettingsBody, req.body);
    const t = o.tenant(req);
    t.store.tx(() => {
      const from = financialsSettingsView(t);
      const to = financialsSettingsPatch(from, patch);
      const asked = { ...from.seats, ...Object.fromEntries(Object.entries(patch.seats ?? {}).filter(([, v]) => v !== undefined)) };
      if (asked.idleValue > asked.heavyValue) throw new HttpError(400, 'seats.idleValue is above seats.heavyValue');
      if (JSON.stringify(from) === JSON.stringify(to)) return;
      t.store.settings.setFinancials(to);
      t.store.events.append({ type: 'financials.settings_changed', data: { from, to, by: personOf(s) } });
    });
    return financialsSettingsView(t);
  });
}
