// The financials of a user's store (issue #3022, design.md "Financials"): the token ledger read as money over a range — rows
// per group against the period before, the forecast, the unit cost of a merged pull request, the model mix, the oversized
// jobs, the cache shifts —, with `key` the jobs of one row; the budget view (part 3); part 5, groups by the job's attribution,
// provider, harness and billing mode, and the `project` filter; part 6, the subscription value of the months the range
// touches; part 7, the reasoning share per model; part 8, the account day budgets; part 11, the cost of each work unit. The
// route (src/http/financials.ts) and a financials usage sink (part 12, ./usage-sinks.ts) read through it, so both answer the
// same numbers. A user store holds one user's jobs only. Counts and metadata only. Read only.
import {
  cacheShifts, entryAt, financialRange, financialRows, FINANCIALS, forecastOf, groupKey, inRange, oversizedJobs, tokensOf, unitCosts,
  type FinancialJobFacts, type FinancialsView, type MergedWork, type RowForecast,
} from '../domain/financials.ts';
import type { FinancialsAsked } from '../domain/financials-query.ts';
import { financialsSettingsOf } from '../domain/financials-settings.ts';
import { financialsValue, financialsValueMonths } from '../domain/financials-value.ts';
import { OUTCOME_EVENTS, WORK_OUTCOMES, workUnitCosts, type OutcomeDone, type WorkOutcome, type WorkUnit } from '../domain/financials-units.ts';
import { financialsReasoning, type ReasoningShiftThresholds, type ReasoningSums } from '../domain/financials-reasoning.ts';
import { usagePricingOf, type Pricing } from '../domain/price-book.ts';
import { budgetUses } from '../domain/financials-budgets.ts';
import { modelRoutingOf } from '../domain/model-routing.ts';
import { workKindOf } from '../domain/skill-library.ts';
import { frontierModelOf, routingSavings, type RoutedJob, type TurnChoice } from '../domain/routing-savings.ts';
import { dayBudgetReadings, dayBudgetsOn, daySpendOf, monthSpendOf, projectMonthBudgetOn, spendOf, tokenBudgetOf } from '../domain/token-budget.ts';
import type { UsageSourceReport } from '../domain/usage.ts';
import type { UserStore } from '../domain/ports.ts';
import type { InstanceSpend } from '../domain/users.ts';
import { sumTokenUse, type TokenLedgerEntry } from '../domain/token-usage.ts';
import { bookOfStore, pricingOfStore } from './usage-pricing.ts';
import { callGroup } from '../domain/call-spend.ts';
import { helperCallers, supportingRowsOf } from './call-spend.ts';
import { attributionSettingsOf, jobAttribution, projectOfJobs } from './usage-attribution.ts';
import { usageValueOfMonths } from './usage-value.ts';

type Store = UserStore;


/**
 * The budget view (part 3): each cap of the user's token budget that is on, against what it counts at `now` — the running
 * jobs, today and this month (UTC) —, whatever the query's range and filters; part 8, each usage source's account day
 * budget (issue #2966), as its reading counts it (`dayBudgetReadings`). Reads the ledger only while a cap is on.
 */
function budgetsOf(store: Store, now: Date, pricing: Pricing | undefined, sources: readonly UsageSourceReport[]): FinancialsView['budgets'] {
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
function savingsOf(store: Store, current: readonly TokenLedgerEntry[], range: { from: string; to: string }, strong: string, pricing: Pricing): FinancialsView['routing'] {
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
function reasoningOf(store: Store, range: FinancialsView['range'], model: string | undefined, ofWork: ((jobId: string) => boolean) | undefined, t: ReasoningShiftThresholds): FinancialsView['reasoning'] {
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
function workUnitsOf(store: Store, units: readonly WorkUnit[], range: { from: string; to: string }, ofWork: (jobId: string) => boolean, kindOf: (jobId: string) => string | undefined, model: string | undefined, pricing: Pricing): FinancialsView['workUnits'] {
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
export function financialsOf(store: Store, q: FinancialsAsked, now: Date, owner?: string, sources: readonly UsageSourceReport[] = []): FinancialsView | undefined {
  const settings = financialsSettingsOf(store.settings.getFinancials());
  const range = financialRange(q.range ?? settings.defaultRange, now, q);
  if (!range) return undefined;
  const trailingFrom = new Date(now.getTime() - settings.trailingDays * 86_400_000).toISOString();
  const facts = new Map<string, FinancialJobFacts | undefined>();
  const since = settings.forecast === 'trailing_average' && trailingFrom < range.previous.from ? trailingFrom : range.previous.from;
  const read = store.tokenLedger.list({ since });
  // Part 14: the jobs of the rows read in one batch, not one read a job, so 90 days of a busy instance read in a few seconds.
  const jobsRead = store.jobs.getMany([...new Set(read.map((e) => e.jobId))]);
  const jobOf = (jobId: string) => jobsRead.get(jobId) ?? store.jobs.get(jobId);
  // Part 5: each job's attribution (issue #3021) under the current settings, as the token ledger reads it.
  const attribution = attributionSettingsOf(store), helperOf = helperCallers(store);
  const factsOf = (jobId: string): FinancialJobFacts | undefined => {
    if (!facts.has(jobId)) {
      const job = jobOf(jobId), route = job?.spec.modelRoute, a = job && jobAttribution(attribution, job, owner);
      facts.set(jobId, job && a ? {
        repo: job.source?.repo, title: job.source?.title, kind: route?.kind, size: route?.size, tier: route?.choice,
        user: a.user, project: a.project, harness: job.spec.executor, ...(q.tag && a.tags[q.tag] ? { tag: a.tags[q.tag] } : {}), helper: helperOf(job),
      } : undefined);
    }
    return facts.get(jobId);
  };
  // A job's work kind: its model route's, else its spec's (a job routing did not route).
  const kindOfJob = (jobId: string): string | undefined => factsOf(jobId)?.kind ?? ((j) => j && workKindOf(j.spec))(jobOf(jobId));
  const ofWork = (jobId: string): boolean => (!q.repo || factsOf(jobId)?.repo === q.repo) && (!q.project || factsOf(jobId)?.project === q.project);
  const kept = (e: TokenLedgerEntry): boolean => ofWork(e.jobId) && (!q.model || e.model === q.model);
  // Issue #3321: by caller or class, the supporting calls outside the ledger join the rows and the total; the rest reads the ledger alone.
  const calls = callGroup(q.by) ? supportingRowsOf(store, { since }).filter((e) => (e.jobId === '' ? !q.repo && !q.project : ofWork(e.jobId)) && (!q.model || e.model === q.model)) : [];
  const ledger = read.filter(kept), all = [...ledger, ...calls];
  const ledgerCurrent = ledger.filter((e) => inRange(e, range));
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
  // Part 14: every row of the merged pull requests' jobs, of any time, in one read.
  const rowsOfJob = new Map<string, TokenLedgerEntry[]>();
  for (const e of store.tokenLedger.list({ jobIds: [...new Set([...mergedJobs.values()].flatMap((j) => [...j]))] })) rowsOfJob.set(e.jobId, [...(rowsOfJob.get(e.jobId) ?? []), e]);
  const merged: MergedWork[] = [...mergedJobs].map(([pullRequest, jobs]) => ({ pullRequest, entries: [...jobs].flatMap((jobId) => rowsOfJob.get(jobId) ?? []).filter((e) => !q.model || e.model === q.model) }));
  const rows = financialRows(current, previous, q.by, factsOf, range, now, forecast, pricing);
  const allUnit = unitCosts(merged, factsOf, undefined, pricing)[0];
  const totalBasis = forecast.method === 'trailing_average' ? { method: forecast.method, trailingDays: forecast.trailingDays, trailingUsd: sumTokenUse(forecast.trailing, pricing).costUsd } : forecast;
  const view: FinancialsView = {
    range, by: q.by,
    total: { ...t, tokens: tokensOf(t), previousCostUsd: p.costUsd, ...(p.costUsd > 0 ? { change: t.costUsd / p.costUsd - 1 } : {}), forecast: forecastOf(totalBasis, t.costUsd, range, now) },
    ...(callGroup(q.by) ? { supportingCalls: ((c) => ({ ...c, tokens: tokensOf(c) }))(sumTokenUse(current.filter((e) => e.call), pricing)) } : {}),
    rows, tiers: financialRows(ledgerCurrent, previous.filter((e) => !e.call), 'tier', factsOf, range, now, forecast, pricing),
    unitCost: { ...(allUnit ? { all: allUnit } : {}), rows: unitCosts(merged, factsOf, q.by, pricing) },
    oversized: oversizedJobs(ledgerCurrent, factsOf, routing.cheap.model, settings.oversized, pricing), cacheShifts: cacheShifts(rows, settings.cacheShift),
    budgets: budgetsOf(store, now, pricing, sources), routing: savingsOf(store, ledgerCurrent, range, routing.strong.model, pricing), settings,
    // Part 6: of every account, whatever the filters, as the seat fees are.
    value: financialsValue(usageValueOfMonths(store, financialsValueMonths(range)), usagePricingOf(store.settings.getUsagePricing()).accounts, settings.seats, now),
    reasoning: reasoningOf(store, range, q.model, q.repo || q.project ? ofWork : undefined, settings.reasoningShift),
    workUnits: workUnitsOf(store, settings.workUnits, range, ofWork, kindOfJob, q.model, pricing),
  };
  if (q.key !== undefined) {
    const of = current.filter((e) => groupKey(e, q.by, factsOf, pricing) === q.key);
    const byJob = new Map<string, TokenLedgerEntry[]>();
    for (const e of of) if (e.jobId) byJob.set(e.jobId, [...(byJob.get(e.jobId) ?? []), e]);
    view.jobs = [...byJob].map(([jobId, es]) => {
      const f = factsOf(jobId), s = sumTokenUse(es, pricing);
      return { jobId, ...(f?.title ? { title: f.title } : {}), ...(f?.repo ? { repo: f.repo } : {}), ...s, tokens: tokensOf(s) };
    }).sort((a, b) => b.costUsd - a.costUsd || a.jobId.localeCompare(b.jobId)).slice(0, FINANCIALS.drillRows);
  }
  return view;
}

/**
 * Part 13: the store's spend in this UTC calendar month so far and in the whole month before, as `financialsOf` of
 * `range=month` with no filter counts its total — what `GET /api/instance` sums over users, nothing named.
 */
export function monthSpendOfStore(store: Store, now: Date): { current: InstanceSpend; previous: InstanceSpend } {
  const range = financialRange('month', now)!;
  const pricing = pricingOfStore(store);
  const all = store.tokenLedger.list({ since: range.previous.from });
  const spendIn = (r: { from: string; to: string }): InstanceSpend => {
    const es = all.filter((e) => inRange(e, r)), t = sumTokenUse(es, pricing);
    return { month: r.from.slice(0, 7), tokens: tokensOf(t), equivalentUsd: t.cost.equivalentUsd, billedUsd: t.cost.billedUsd, costKnown: t.cost.costKnown, jobs: new Set(es.map((e) => e.jobId)).size };
  };
  return { current: spendIn(range), previous: spendIn(range.previous) };
}
