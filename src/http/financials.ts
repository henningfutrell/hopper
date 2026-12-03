// The financials' read (issue #3022 part 1, design.md "Financials"): GET /api/usage/financials, the request's user's token
// ledger read as money over a range — rows per group against the period before, the run-rate forecast, the unit cost of a
// merged pull request, the model mix, the oversized jobs, the cache shifts — as JSON or CSV, and with `key` the jobs of one
// row; the budget view (part 3), each cap of the token budget against its spend; part 4, the default range, the forecast method and the thresholds from the financials settings; part 5, groups by the job's attribution, provider, harness and billing mode, and the `project` filter; part 6, the subscription value of the months the range touches; part 7, the reasoning share per model from the usage events; part 8, the account day budgets in the budget view; part 11, the cost of each work unit the settings name. A user store holds one user's jobs only, so a person reads only their own rows. Counts and metadata only. Read only.
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import {
  cacheShifts, entryAt, FINANCIAL_GROUPS, FINANCIAL_RANGES, financialCsv, financialRange, financialRows, FINANCIALS, forecastOf, groupKey, inRange, oversizedJobs, tokensOf, unitCosts,
  type FinancialJobFacts, type FinancialsView, type MergedWork, type RowForecast,
} from '../domain/financials.ts';
import { financialsSettingsOf } from '../domain/financials-settings.ts';
import { financialsValue, financialsValueMonths } from '../domain/financials-value.ts';
import { OUTCOME_EVENTS, WORK_OUTCOMES, workUnitCosts, type OutcomeDone, type WorkOutcome, type WorkUnit } from '../domain/financials-units.ts';
import { financialsReasoning, type ReasoningShiftThresholds, type ReasoningSums } from '../domain/financials-reasoning.ts';
import { usagePricingOf } from '../domain/price-book.ts';
import { usageValueOfMonths } from './usage-value.ts';
import { budgetUses } from '../domain/financials-budgets.ts';
import { modelRoutingOf } from '../domain/model-routing.ts';
import { workKindOf } from '../domain/skill-library.ts';
import { frontierModelOf, routingSavings, type RoutedJob, type TurnChoice } from '../domain/routing-savings.ts';
import { dayBudgetReadings, dayBudgetsOn, daySpendOf, monthSpendOf, projectMonthBudgetOn, spendOf, tokenBudgetOf } from '../domain/token-budget.ts';
import type { UsageSourceReport } from '../domain/usage.ts';
import type { Clock } from '../domain/ports.ts';
import { bookOfStore, pricingOfStore } from '../engine/usage-pricing.ts';
import type { Pricing } from '../domain/price-book.ts';
import { sumTokenUse, type TokenLedgerEntry } from '../domain/token-usage.ts';
import { TAG_KEYS } from '../domain/usage-attribution.ts';
import { attributionSettingsOf, jobAttribution, projectOfJobs } from '../engine/usage-attribution.ts';
import { HttpError, parseWith } from './errors.ts';
import { ownerOf } from './ui/usage-attribution.ts';
import type { Operation } from './openapi-operation.ts';
import type { TenantParts } from './tenants.ts';

export const financialsQuery = z.object({
  range: z.enum(FINANCIAL_RANGES).optional(),
  from: z.iso.date().optional(),
  to: z.iso.date().optional(),
  by: z.enum(FINANCIAL_GROUPS).default('repo'),
  repo: z.string().regex(/^[\w.-]+\/[\w.-]+$/).optional(),
  model: z.string().min(1).max(200).optional(),
  project: z.string().min(1).max(200).optional(),
  tag: z.enum(TAG_KEYS).optional(),
  key: z.string().min(1).max(500).optional(),
  format: z.enum(['json', 'csv']).default('json'),
}).refine((q) => q.by !== 'tag' || q.tag !== undefined, { message: 'by=tag needs tag' }).refine((q) => (q.range === 'custom') === (q.from !== undefined && q.to !== undefined) && (q.range === 'custom' || (q.from === undefined && q.to === undefined)), { message: 'a custom range needs from and to, and only a custom range takes them' });

export const FINANCIALS_OPERATIONS: Operation[] = [
  { method: 'get', path: '/api/usage/financials', tag: 'Machines and usage', summary: 'The financials: spend by repository, project, user, tag, model, provider, tier, job kind, harness, account, billing mode, machine, day or job, with trends, forecast and unit cost', description: 'The request\'s user\'s token ledger (issue #2302) read as money (issue #3022). Every cost is the ledger\'s estimate at list price (`costUsd`, `costKnown`), not a bill; each total, row and drilled job also carries `cost` (issue #3021): `equivalentUsd` (the same list-price equivalent), `billedUsd` (the part on accounts whose billing mode bills tokens: `usage-based`, `api-key`), `costKnown`, `unpricedTokens`. `range`: `day` (today, UTC), `week` (the last 7 UTC days), `month` (this calendar month, against the whole month before; with no `range`, the financials settings\' `defaultRange`, default `month`, `GET /api/financials-settings`) or `custom` with `from` and `to` (UTC dates, both in it, against as many days before it); `range` answers its `from` and `to` (exclusive) and `previous`. A row counts on its session\'s last counted message, as the ledger\'s `day` group. `by`: `repo` (default), `model`, `tier` (the model tier model routing chose, `cheap` or `strong`, issue #2848), `kind` (the work kind: `code`, `research`, `proposal`, `tend`), `account`, `machine`, `day`, `job`, and (part 5) `user` (the hopper user who owns the job), `project`, `tag` (the values of the tag key `tag` names: `team`, `feature`, `environment`, `cost_center`, `product`; needed with `by=tag`) — the job\'s attribution, issue #3021, `GET /api/usage/attribution`; work it does not name is `(unattributed)` —, `provider` (the model\'s, as its price names it), `harness` (the job\'s executor) or `billing_mode` (the account\'s: `subscription`, `usage-based`, `api-key`); a group the ledger cannot name is `(none)`. Filters: `repo` (`owner/name`), `model`, `project` (a project\'s name, as `by=project` names it). `total`: the range\'s totals with `tokens`, `previousCostUsd`, `change` and `forecast`. `rows`: per group, the costliest first: `jobs`, `tokens`, `share` of the cost, `previousCostUsd`, `previousTokens`, `change` (absent when the period before spent none), `cacheReadRatio` and `previousCacheReadRatio`, `forecast` (not for `day` or `job`). A forecast is by the settings\' method, its inputs given so a person can check it: the run rate, `{ method: run_rate, spentUsd, elapsedDays, days, forecastUsd }`, or the trailing average, `{ method: trailing_average, spentUsd, elapsedDays, days, trailingDays, trailingUsd, forecastUsd }` (the spend so far, and `trailingUsd` over `trailingDays` for each day left). `tiers`: the rows by tier, the model mix. `unitCost`: the pull requests merged in the range — each one\'s cost is every ledger row of the jobs that recorded its merge, of any time — as `all` and per `by` group: `count`, `meanUsd`, `medianUsd`, `worstDecileUsd` (the 90th percentile), `meanTokens`. `oversized`: the range\'s jobs on the strong tier of the settings\' sizes (default small) and most tokens (default any), at most 20, with `cheapModel` (the cheap tier\'s model, an alias as the price list names it), `cheapCostUsd` and `savingUsd` at list price (absent when that model has no price). `cacheShifts`: the rows whose cache read ratio fell to at most the settings\' share (default half) of a ratio of at least their minimum (default 20%) in the period before, over at least their tokens (default 1M) in each, with `why`. `settings`: the financials settings the view was read with. `key` (a row\'s key): also `jobs`, the jobs of that row, the costliest first, at most 100, with their title and repository: the drill down. `budgets` (part 3): each cap of the token budget that is on, against what it counts now, whatever the range and filters — a running job against `jobTokens` and `jobCostUsd` (since it was let go on, when it was), today against the day caps and this UTC month against the month caps, in all (`key` `all`) and per repository —: `cap`, `window` (`job`, `day`, `month`), `key`, `period`, `unit` (`tokens`, `USD`), `limit`, `used`, `share`, `reached`, and for a month cap its run-rate `forecast` (`used`, `elapsedDays`, `days`, `forecastUsed`); and (part 8) each usage source\'s account day budget (issue #2966, the source\'s `dayCostUsd`), cap `accountDayCostUsd`, window `day`, `key` and `source` the usage source, `account` its account\'s identity, `unit` `USD`, against what its account\'s jobs spent today as its `day budget` reading counts it — reached, its jobs run on the soft lanes —; the nearest to its cap first. `routing` (issue #3020 part 7): the routing savings of the range\'s routed jobs (a job model routing or the routing policy chose the model of): `jobs`, `actualUsd`, `frontierUsd` (the same tokens at each job\'s frontier model\'s price), `savingUsd`, `savingShare`, summed over the jobs whose frontier model has a price (`unpriced`: the others); `rows`, at most 20, the largest saving first: `jobId`, `title`, `repo`, `frontier`, `models`, `actualUsd`, `frontierUsd`, `savingUsd`; `shadow`, per strategy: `runs`, `same`, `differ`, `refused`, and for the runs that chose another model `actualUsd` and `wouldUsd`, `unpriced`; `turns`: the `stage` strategy\'s per-turn choices, `efficient`, `frontier` and `signals`. `value` (part 6): the subscription value of the UTC calendar months the range touches (at most 12, the newest last), of every account whatever the filters: `months`, `thresholds` (the settings\' `seats`), `seats` — each subscription account and month, the newest month first and in it the idle seats first: `account`, `month`, `equivalentUsd`, `tokens`, `jobs`, `elapsedDays` of `days`, and with a seat fee (`GET /api/usage/pricing`) `seatFeeUsd`, `seatValue` (the equivalent over the fee), `paceValue` (the equivalent over the fee times `elapsedDays / days`) and `use` (`idle` under `idleValue`, `heavy` at `heavyValue` or more, else `normal`); a seat with a fee and no spend in a month is in it, idle —, `billed` (each `usage-based` or `api-key` account and month: `mode`, `equivalentUsd`, `billedUsd`, `tokens`, `jobs`), and `idle` and `heavy` (the seats of the newest month that are so). `reasoning` (part 7): from the usage events (issue #3019, `GET /api/usage/stats`) of the range and of the period before, the filters applied: `metered` (an event is in either), `thresholds` (the settings\' `reasoningShift`), `rows` — each model of either period, the most reasoning first: `calls`, `output`, `reasoning` (the part of the output that was reasoning), `share` (reasoning over output, absent with no output) and the period before\'s `previousCalls`, `previousOutput`, `previousReasoning`, `previousShare` —, and `shifts`: the models whose share rose to at least the settings\' `riseFactor` (default 2) times the share before, to at least `minShare` (default 10%), over at least `minTokens` output tokens (default 100k) in each period, with `why`. `workUnits` (part 11): each work unit the financials settings name, in their order: `name`, `outcome`, `kinds`, `count` (how many were done in the range: a pull request merged once, a job finished once, a work item\'s issue closed once; done by jobs the filters keep, and with `kinds` by a job of one of them), `costUsd`, `costKnown` and `tokens` (every ledger row of the jobs that did them, of any time, `model` applied), and with one done `spread` (`count`, `meanUsd`, `medianUsd`, `worstDecileUsd`, `meanTokens`). `format=csv`: the rows as CSV (`text/csv`), a header line first, with `equivalentUsd` and `billedUsd`. Counts only. 400: a bad query.', query: financialsQuery, returns: '`FinancialsView` `{ range, by, total, rows: FinancialRow[], tiers: FinancialRow[], unitCost: { all?: UnitCost, rows: UnitCost[] }, oversized: OversizedJob[], cacheShifts: CacheShift[], budgets: BudgetUse[], routing: RoutingSavings, settings: FinancialsSettings, value: FinancialsValue, reasoning: FinancialsReasoning, workUnits: WorkUnitCost[], jobs?: (TokenTotals & { jobId, title?, repo?, tokens })[] }`, or CSV', errors: [400] },
];


/**
 * The budget view (part 3): each cap of the user's token budget that is on, against what it counts at `now` — the running
 * jobs, today and this month (UTC) —, whatever the query's range and filters; part 8, each usage source's account day
 * budget (issue #2966), as its reading counts it (`dayBudgetReadings`). Reads the ledger only while a cap is on.
 */
function budgetsOf(store: TenantParts['store'], now: Date, pricing: Pricing | undefined, sources: readonly UsageSourceReport[]): FinancialsView['budgets'] {
  const budget = tokenBudgetOf(store.settings.getTokenBudget());
  const at = now.toISOString(), day = at.slice(0, 10), month = at.slice(0, 7);
  const states = sources.map(({ name, ...state }) => ({ name, state }));
  const accountDays = dayBudgetsOn(states.map((x) => x.state))
    ? dayBudgetReadings(states, store.tokenLedger.list({ since: `${day}T00:00:00.000Z` }), at, bookOfStore(store)).map((r) => ({
      source: r.source, account: sources.find((x) => x.name === r.source)?.account?.identity, day, limit: r.limit, used: r.used,
    }))
    : [];
  if (accountDays.length === 0 && Object.values(budget).every((v) => !(v > 0))) return [];
  const entries = store.tokenLedger.list({ since: `${month}-01T00:00:00.000Z` });
  const jobs = store.jobs.getMany([...new Set(entries.map((e) => e.jobId))]);
  const repoOf = (id: string) => jobs.get(id)?.source?.repo;
  const projectOf = projectOfJobs(store, projectMonthBudgetOn(budget), jobs);
  const running = budget.jobTokens > 0 || budget.jobCostUsd > 0
    ? store.jobs.list({ status: ['running'] }).map((j) => ({ jobId: j.id, title: j.source?.title, repo: j.source?.repo, spend: spendOf(sumTokenUse(store.tokenLedger.list({ jobId: j.id }), pricing)), from: j.budgetFrom }))
    : [];
  return budgetUses({ budget, now, day: daySpendOf(entries, day, repoOf, pricing), month: monthSpendOf(entries, month, repoOf, pricing, projectOf), running, accountDays });
}

/**
 * The routing savings of the range's rows (issue #3020 part 7): each routed job priced at its frontier model, its shadow
 * run, and the `job.turn_routed` choices of the range's jobs, made in the range.
 */
function savingsOf(store: TenantParts['store'], current: readonly TokenLedgerEntry[], range: { from: string; to: string }, strong: string, pricing: Pricing): FinancialsView['routing'] {
  const jobs = store.jobs.getMany([...new Set(current.map((e) => e.jobId))]);
  const routed = new Map<string, RoutedJob | undefined>();
  for (const [id, j] of jobs) {
    const frontier = frontierModelOf(j.spec, strong), sh = j.spec.routingPolicy?.shadow;
    routed.set(id, frontier ? { frontier, title: j.source?.title, repo: j.source?.repo, ...(sh ? { shadow: sh } : {}) } : undefined);
  }
  const turns = store.events.between(['job.turn_routed'], range.from).filter((e) => e.at < range.to && e.jobId !== undefined && jobs.has(e.jobId)).map((e) => e.data as unknown as TurnChoice);
  return routingSavings(current, (id) => routed.get(id), turns, pricing);
}

/**
 * The reasoning share (part 7): each model's usage events (issue #3019) of the range and of the period before, summed by the
 * store in one statement each, the query's filters applied — `model` on the events, `repo` and `project` by their jobs.
 */
function reasoningOf(store: TenantParts['store'], range: FinancialsView['range'], model: string | undefined, ofWork: ((jobId: string) => boolean) | undefined, t: ReasoningShiftThresholds): FinancialsView['reasoning'] {
  const jobIds = ofWork ? store.usageEvents.jobIds(range.previous.from).filter(ofWork) : undefined;
  const sums = (r: { from: string; to: string }): ReasoningSums[] => store.usageEvents.stats({ from: r.from, to: r.to, grain: 'range', groupBy: ['model'], filters: model ? { model: [model] } : {}, ...(jobIds ? { jobIds } : {}), cost: false })
    .sums.map((s) => ({ model: s.keys.model ?? '(none)', calls: s.calls, output: s.output, reasoning: s.reasoning }));
  return financialsReasoning(sums(range), sums(range.previous), t);
}

/**
 * The work units (part 11): each outcome the settings' units name, done in the range — a pull request merged (the jobs that
 * recorded its merge), a job finished (once a job), an issue closed (once an item; the jobs of its item) —, of the work the
 * query's filters keep, costed by every ledger row of its jobs, `model` applied. Reads no event while no unit is named.
 */
function workUnitsOf(store: TenantParts['store'], units: readonly WorkUnit[], range: { from: string; to: string }, ofWork: (jobId: string) => boolean, kindOf: (jobId: string) => string | undefined, model: string | undefined, pricing: Pricing): FinancialsView['workUnits'] {
  if (units.length === 0) return [];
  const done = Object.fromEntries(WORK_OUTCOMES.map((o) => [o, [] as OutcomeDone[]])) as Record<WorkOutcome, OutcomeDone[]>;
  const named = WORK_OUTCOMES.filter((o) => units.some((u) => u.outcome === o));
  const byId = new Map<string, OutcomeDone>();
  for (const e of store.events.between(named.map((o) => OUTCOME_EVENTS[o]), range.from)) {
    if (e.at >= range.to) continue;
    const outcome = WORK_OUTCOMES.find((o) => OUTCOME_EVENTS[o] === e.type)!;
    const id = outcome === 'pull_request_merged' ? (e.data as { pullRequest: string }).pullRequest : outcome === 'issue_closed' ? (e.data as { key: string }).key : e.jobId;
    if (!id) continue;
    const jobIds = (outcome === 'issue_closed' ? store.jobs.idsOfItem(id) : e.jobId ? [e.jobId] : []).filter(ofWork);
    if (jobIds.length === 0) continue;
    const seen = byId.get(`${outcome} ${id}`);
    if (seen) { seen.jobIds = [...new Set([...seen.jobIds, ...jobIds])]; continue; }
    const d = { id, jobIds };
    byId.set(`${outcome} ${id}`, d); done[outcome].push(d);
  }
  const entries = new Map<string, TokenLedgerEntry[]>();
  const entriesOf = (jobId: string): TokenLedgerEntry[] => {
    if (!entries.has(jobId)) entries.set(jobId, store.tokenLedger.list({ jobId }).filter((e) => !model || e.model === model));
    return entries.get(jobId)!;
  };
  return workUnitCosts(units, done, entriesOf, kindOf, pricing);
}

/**
 * The financials of a user's store for a query, at `now`; `owner`: the hopper user who owns its jobs; `sources`: the user's
 * usage sources and their states, for the account day budgets. Undefined for a custom range that ends before it starts.
 */
export function financialsOf(store: TenantParts['store'], q: z.infer<typeof financialsQuery>, now: Date, owner?: string, sources: readonly UsageSourceReport[] = []): FinancialsView | undefined {
  const settings = financialsSettingsOf(store.settings.getFinancials());
  const range = financialRange(q.range ?? settings.defaultRange, now, q);
  if (!range) return undefined;
  const trailingFrom = new Date(now.getTime() - settings.trailingDays * 86_400_000).toISOString();
  const facts = new Map<string, FinancialJobFacts | undefined>();
  // Part 5: each job's attribution (issue #3021) under the current settings, as the token ledger reads it.
  const attribution = attributionSettingsOf(store);
  const factsOf = (jobId: string): FinancialJobFacts | undefined => {
    if (!facts.has(jobId)) {
      const job = store.jobs.get(jobId), route = job?.spec.modelRoute, a = job && jobAttribution(attribution, job, owner);
      facts.set(jobId, job && a ? {
        repo: job.source?.repo, title: job.source?.title, kind: route?.kind, size: route?.size, tier: route?.choice,
        user: a.user, project: a.project, harness: job.spec.executor, ...(q.tag && a.tags[q.tag] ? { tag: a.tags[q.tag] } : {}),
      } : undefined);
    }
    return facts.get(jobId);
  };
  // A job's work kind: its model route's, else its spec's (a job routing did not route).
  const kindOfJob = (jobId: string): string | undefined => factsOf(jobId)?.kind ?? ((j) => j && workKindOf(j.spec))(store.jobs.get(jobId));
  const ofWork = (jobId: string): boolean => (!q.repo || factsOf(jobId)?.repo === q.repo) && (!q.project || factsOf(jobId)?.project === q.project);
  const kept = (e: TokenLedgerEntry): boolean => ofWork(e.jobId) && (!q.model || e.model === q.model);
  const since = settings.forecast === 'trailing_average' && trailingFrom < range.previous.from ? trailingFrom : range.previous.from;
  const all = store.tokenLedger.list({ since }).filter(kept);
  const current = all.filter((e) => inRange(e, range)), previous = all.filter((e) => inRange(e, range.previous));
  // Priced by the user's price book, with each account's billing mode (issue #3021).
  const pricing = pricingOfStore(store);
  const routing = modelRoutingOf(store.settings.getModelRouting());
  const t = sumTokenUse(current, pricing), p = sumTokenUse(previous, pricing);
  // The trailing days, up to now: what the trailing-average forecast counts.
  const nowAt = now.toISOString();
  const forecast: RowForecast = settings.forecast === 'trailing_average'
    ? { method: 'trailing_average', trailingDays: settings.trailingDays, trailing: all.filter((e) => entryAt(e) >= trailingFrom && entryAt(e) < nowAt) }
    : { method: 'run_rate' };
  // Each merged pull request of the range, and the jobs that recorded its merge.
  const mergedJobs = new Map<string, Set<string>>();
  for (const e of store.events.between(['job.pull_request_merged'], range.from)) {
    if (!e.jobId || e.at >= range.to || !ofWork(e.jobId)) continue;
    const pr = (e.data as { pullRequest: string }).pullRequest;
    mergedJobs.set(pr, (mergedJobs.get(pr) ?? new Set()).add(e.jobId));
  }
  const merged: MergedWork[] = [...mergedJobs].map(([pullRequest, jobs]) => ({ pullRequest, entries: [...jobs].flatMap((jobId) => store.tokenLedger.list({ jobId })).filter((e) => !q.model || e.model === q.model) }));
  const rows = financialRows(current, previous, q.by, factsOf, range, now, forecast, pricing);
  const allUnit = unitCosts(merged, factsOf, undefined, pricing)[0];
  const totalBasis = forecast.method === 'trailing_average' ? { method: forecast.method, trailingDays: forecast.trailingDays, trailingUsd: sumTokenUse(forecast.trailing, pricing).costUsd } : forecast;
  const view: FinancialsView = {
    range, by: q.by,
    total: { ...t, tokens: tokensOf(t), previousCostUsd: p.costUsd, ...(p.costUsd > 0 ? { change: t.costUsd / p.costUsd - 1 } : {}), forecast: forecastOf(totalBasis, t.costUsd, range, now) },
    rows, tiers: financialRows(current, previous, 'tier', factsOf, range, now, forecast, pricing),
    unitCost: { ...(allUnit ? { all: allUnit } : {}), rows: unitCosts(merged, factsOf, q.by, pricing) },
    oversized: oversizedJobs(current, factsOf, routing.cheap.model, settings.oversized, pricing), cacheShifts: cacheShifts(rows, settings.cacheShift),
    budgets: budgetsOf(store, now, pricing, sources), routing: savingsOf(store, current, range, routing.strong.model, pricing), settings,
    // Part 6: of every account, whatever the filters, as the seat fees are.
    value: financialsValue(usageValueOfMonths(store, financialsValueMonths(range)), usagePricingOf(store.settings.getUsagePricing()).accounts, settings.seats, now),
    reasoning: reasoningOf(store, range, q.model, q.repo || q.project ? ofWork : undefined, settings.reasoningShift),
    workUnits: workUnitsOf(store, settings.workUnits, range, ofWork, kindOfJob, q.model, pricing),
  };
  if (q.key !== undefined) {
    const of = current.filter((e) => groupKey(e, q.by, factsOf, pricing) === q.key);
    const byJob = new Map<string, TokenLedgerEntry[]>();
    for (const e of of) byJob.set(e.jobId, [...(byJob.get(e.jobId) ?? []), e]);
    view.jobs = [...byJob].map(([jobId, es]) => {
      const f = factsOf(jobId), s = sumTokenUse(es, pricing);
      return { jobId, ...(f?.title ? { title: f.title } : {}), ...(f?.repo ? { repo: f.repo } : {}), ...s, tokens: tokensOf(s) };
    }).sort((a, b) => b.costUsd - a.costUsd || a.jobId.localeCompare(b.jobId)).slice(0, FINANCIALS.drillRows);
  }
  return view;
}

export function financialsRoutes(app: FastifyInstance, o: { tenant: (req: FastifyRequest) => TenantParts; clock: Clock }): void {
  app.get('/api/usage/financials', async (req, reply) => {
    const q = parseWith(financialsQuery, req.query);
    const t = o.tenant(req);
    const view = financialsOf(t.store, q, o.clock.now(), ownerOf(req), t.engine.getUsageSources());
    if (!view) throw new HttpError(400, 'to is before from');
    if (q.format === 'csv') return reply.type('text/csv; charset=utf-8').header('content-disposition', `attachment; filename="financials-${q.by}-${view.range.from.slice(0, 10)}.csv"`).send(financialCsv(view.rows));
    return view;
  });
}
