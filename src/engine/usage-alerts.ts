// Usage alerts at a checkpoint (issue #3023, design.md "Usage alerts"): after a checkpoint keeps a running job's token use,
// and before the budget pause looks at it, each budget alert rule looks at the job's budget, the day's and its repository's
// day; it raises an alert at each share it reaches (`usage_alert.raised`, on the job's timeline for the job's own budget) and
// clears the open ones the numbers no longer hold (`usage_alert.cleared`). Reads the ledger only while a budget is on or an
// alert of the job's subjects is open. Part 2: each runaway job rule looks at the job's usage events in its window; one
// whose action is `park` parks the job as the budget pause does, when it raises its alert. Never throws: an alert is a
// notice, never the reason a checkpoint fails. Part 3: the spike pass (`alertSpikes`), every SPIKES_EVERY_MS on the host that
// holds its lease, sums each spike rule's window and the same window on the days before, raises and clears; no job's.
// Part 6: each drift rule looks at the job's model calls in its window, against the routing policy and the price book now.
// Part 7: each rogue prompt rule looks at the token counts of the job's model calls in its window, unless the job's routing
// policy turns the rogue prompt rules off (issue #3020 part 8): then it reads no call, and an open alert clears. Part 10: the
// budget rules also look at the month budgets; the ledger is read from the month's start only while a month cap is on or a
// month alert of the job's subjects is open. Part 11: a runaway rule whose action is `hold` holds the waiting jobs of the
// runaway job's repository while its alert is open, unacknowledged and not snoozed (`alertHeldOf`, a Decision's input).
// Part 13: an alert raised in quiet hours is sent when they end (`alertQuietEnded`, with the spike pass). Part 14: the
// reconciliation pass is `usage-alert-reconcile.ts`, which raises and clears through `raise` and `clear` here. Part 15:
// the budget rules also look at each usage source's account day budget (issue #2966), from its state and the day's ledger.
// Part 16: a rogue prompt rule's `reasoning` check reads its baseline (`usage-alert-reasoning.ts`); so do `size` (part 17) and `new` (part 18).
// Part 19: its `tier` check reads the job's model route and the price book's input prices. Part 22: each spike rule per job
// looks at the job's calls in its window against the usual minute (`minuteBaselineOf`); the spike pass leaves those rules alone.
// Issue #3022 part 14: the budget rules also look at the month budget of the job's project, its usage attribution's.
// Part 25: every pass reads the rules of the policy layers (`alertRulesOf`): the org layer's, then the user's own.
import { randomUUID } from 'node:crypto';
import { accountDays, dayBudgetsOn, daySpendOf, monthBudgetOn, monthSpendOf, projectMonthBudgetOn, spendOf, tokenBudgetOf } from '../domain/token-budget.ts';
import { sumTokenUse } from '../domain/token-usage.ts';
import { PROXY_PUSH_EVENTS, PUSHES_READ } from '../domain/kept-work.ts';
import { pushTimesOf, RUNAWAY_WINDOW_CALLS, runawayCrossings, runawayHolds, windowUseOf, type RunawayAlertRule, type WindowUse } from '../domain/usage-alert-runaway.ts';
import { budgetCrossings, planAlerts, type BudgetAlertRule, type UsageAlert, type UsageAlertClearWhy, type UsageAlertFacts, type RuleEvaluation, type UsageAlertRule } from '../domain/usage-alerts.ts';
import { jobRateOf, jobSpikeCrossings, spikeCrossings, spikeWindows, type SpikeAlertRule } from '../domain/usage-alert-spike.ts';
import { driftCrossings, windowCallsOf, type DriftAlertRule, type DriftTests } from '../domain/usage-alert-drift.ts';
import { promptCrossings, tierOf, type PromptAlertRule } from '../domain/usage-alert-prompt.ts';
import { minuteBaselineOf, reasoningBaselineOf, seenBaselineOf, sizeBaselineOf } from './usage-alert-reasoning.ts';
import { quietEnded } from '../domain/usage-alert-quiet.ts';
import { effectiveAlertRules } from '../domain/usage-alert-policy.ts';
import { usageGuardOf } from '../domain/routing-policy.ts';
import type { UsageEvent } from '../domain/usage-events.ts';
import { effectivePolicy, modelAllowed } from '../domain/routing-policy.ts';
import type { UserStore } from '../domain/ports.ts';
import type { Job, JobId } from '../domain/types.ts';
import { capsOf, jobSpend } from './token-budget.ts';
import { bookOfStore, tierPricingOf } from './usage-pricing.ts';
import { projectOfJobs } from './usage-attribution.ts';
import { nowIso, type EngineContext } from './context.ts';

/** What the checkpoint's alerts read; the routing policy's org layer is absent where no instance gives one. */
export type AlertContext = Pick<EngineContext, 'store' | 'clock'> & Partial<Pick<EngineContext, 'routingPolicy' | 'usage'>>;

/** The rules that apply to the user's jobs now (part 25): the org layer's, then the user's own, as the overrides leave them. */
export const alertRulesOf = (c: AlertContext): UsageAlertRule[] =>
  effectiveAlertRules({ ...(c.routingPolicy?.alerts ? { org: c.routingPolicy.alerts() } : {}), user: c.store.settings.getUsageAlerts(), userId: c.routingPolicy?.userId ?? '', now: c.clock.now() });

const anyCap = (caps: object): boolean => Object.values(caps).some((v) => typeof v === 'number' && v > 0);

const raisedData = (a: UsageAlert) => ({
  alertId: a.id, rule: a.rule, kind: a.kind, severity: a.severity, ...(a.budget ? { budget: a.budget } : {}),
  ...(a.metric ? { metric: a.metric, windowMinutes: a.windowMinutes } : {}), ...(a.action ? { action: a.action } : {}),
  ...(a.baselineDays !== undefined ? { baselineDays: a.baselineDays, baseline: a.baseline } : {}), ...(a.check ? { check: a.check, ...(a.model ? { model: a.model } : {}), ...(a.harness ? { harness: a.harness } : {}), ...(a.routedModel ? { routedModel: a.routedModel } : {}), windowMinutes: a.windowMinutes } : {}),
  ...(a.promptHash ? { promptHash: a.promptHash } : {}), subject: a.subject, period: a.period, ...(a.quiet ? { quiet: true as const } : {}),
  threshold: a.threshold, used: a.used, cap: a.cap, unit: a.unit, ...(a.repo ? { repo: a.repo } : {}), text: a.text,
});

export function clear(store: UserStore, a: UsageAlert, at: string, why: UsageAlertClearWhy): void {
  if (!store.usageAlerts.clear(a.id, at, why)) return;
  store.events.append({ type: 'usage_alert.cleared', ...(a.jobId ? { jobId: a.jobId } : {}), data: { alertId: a.id, rule: a.rule, subject: a.subject, why } });
}

export function raise(store: UserStore, facts: UsageAlertFacts, at: string): UsageAlert | undefined {
  const a = store.usageAlerts.raise(facts, randomUUID(), at);
  if (!a) return undefined;
  store.events.append({ type: 'usage_alert.raised', ...(a.jobId && a.subject.startsWith('job:') ? { jobId: a.jobId } : {}), data: raisedData(a) });
  return a;
}

/**
 * Raise and clear the usage alerts a checkpoint of `jobId` calls for; a runaway alert whose rule parks parks the job, by
 * its run (`park`, as the budget pause), marked `budgetPaused` with the alert's words. Never throws.
 */
export function alertUsage(c: AlertContext, jobId: string, park: (jobId: string) => boolean): void {
  try {
    const all = alertRulesOf(c);
    alertBudgets(c, jobId, all.filter((r): r is BudgetAlertRule => r.kind === 'budget'), all.map((r) => r.id));
    const why = alertRunaway(c, jobId, all.filter((r): r is RunawayAlertRule => r.kind === 'runaway'));
    if (why) parkRunaway(c, jobId, why, park);
    alertDrift(c, jobId, all.filter((r): r is DriftAlertRule => r.kind === 'drift'));
    alertWindows(c, jobId, all.filter((r): r is PromptAlertRule => r.kind === 'prompt'), (rule, job, calls, j) => {
      const read = usageGuardOf(j.spec.routingPolicy).promptRules ? calls : [];
      const usual = rule.check === 'size' ? sizeBaselineOf(c.store, rule, job.repo, read) : undefined, seen = rule.check === 'new' ? seenBaselineOf(c.store, rule, job.repo, read) : undefined;
      const tier = rule.check === 'tier' && read.length > 0 ? tierOf(j.spec.modelRoute, read, tierPricingOf(c.store)) : undefined;
      return promptCrossings(rule, { job, calls: read, ...(rule.check === 'reasoning' ? { baseline: reasoningBaselineOf(c.store, rule, job.repo, read) } : {}), ...(usual ? { usual } : {}), ...(seen ? { seen } : {}), ...(tier ? { tier } : {}) });
    });
    alertWindows(c, jobId, all.filter((r): r is SpikeAlertRule => r.kind === 'spike' && r.per === 'job'), (rule, job, calls) => {
      const baseline = minuteBaselineOf(c.store, rule, job.repo, calls);
      return jobSpikeCrossings(rule, { job, ...(baseline ? { rate: jobRateOf(calls, rule.windowMinutes), baseline } : {}) });
    });
  } catch (e) {
    console.warn(`hopper: the usage alerts of job ${jobId} could not be checked: ${(e as Error).message}`);
  }
}

/** The budget alerts of a checkpoint of `jobId`. `ids`: every rule's, so an open alert of a rule taken away clears. */
function alertBudgets(c: AlertContext, jobId: string, rules: BudgetAlertRule[], ids: string[]): void {
  const { store } = c;
  store.tx(() => {
    const job = store.jobs.get(jobId);
    if (!job) return;
    const at = nowIso(c), day = at.slice(0, 10);
    const user = tokenBudgetOf(store.settings.getTokenBudget()), own = capsOf(store, job);
    const repo = job.source?.repo;
    // Issue #3022 part 14: the job's project, read only while a project cap is on or a project alert is open.
    const projectOn = projectMonthBudgetOn(user) || store.usageAlerts.open().some((a) => a.subject.startsWith('project:'));
    const project = projectOfJobs(store, projectOn, new Map([[jobId, job]]))?.(jobId);
    const subjects = [`job:${jobId}`, 'day', 'month', ...(repo ? [`repo:${repo}`] : []), ...(project !== undefined ? [`project:${project}`] : [])];
    const open = store.usageAlerts.open().filter((a) => subjects.includes(a.subject) || a.budget === 'accountDayCostUsd');
    // A rule taken away: its open alerts of these subjects clear.
    for (const a of open) if (!ids.includes(a.rule)) clear(store, a, at, 'off');
    // Part 15: the usage sources with an account day budget (issue #2966); their states only, no read of usage.
    const sources = (c.usage?.() ?? []).map((u) => ({ name: u.name, state: u.state?.() })), accountCaps = dayBudgetsOn(sources.map((s) => s.state));
    if (!anyCap(user) && !anyCap(own) && !accountCaps && !open.some((a) => rules.some((r) => r.id === a.rule))) return;
    const month = at.slice(0, 7), byMonth = monthBudgetOn(user) || open.some((a) => a.budget?.toLowerCase().includes('month'));
    const entries = store.tokenLedger.list({ since: `${byMonth ? `${month}-01` : day}T00:00:00.000Z` });
    const jobs = store.jobs.getMany([...new Set(entries.map((e) => e.jobId))]);
    const repoOf = (id: string): string | undefined => jobs.get(id)?.source?.repo;
    const projectOf = project !== undefined ? projectOfJobs(store, true, jobs) : undefined;
    const dayUse = daySpendOf(entries, day, repoOf), monthUse = byMonth ? monthSpendOf(entries, month, repoOf, undefined, projectOf) : undefined;
    const spent = spendOf(sumTokenUse(store.tokenLedger.list({ jobId })));
    const from = job.budgetFrom;
    const spend = { tokens: spent.tokens - (from?.tokens ?? 0), costUsd: spent.costUsd - (from?.costUsd ?? 0) };
    const accounts = accountCaps ? accountDays(sources, entries, at, bookOfStore(store)) : [];
    for (const rule of rules) {
      const e = budgetCrossings(rule, { job: { id: jobId, repo, project, spend, caps: own }, day: dayUse, ...(monthUse ? { month: monthUse } : {}), caps: user, accounts });
      // An account whose day budget is gone has no base now: its open alert clears too.
      e.bases.push(...open.filter((a) => a.rule === rule.id && a.budget === 'accountDayCostUsd').map((a) => a.base));
      const plan = planAlerts(rule, e, open, { now: at, lastClearedAt: (k) => store.usageAlerts.lastClearedAt(k), raisedToday: store.usageAlerts.raisedSince(rule.id, `${day}T00:00:00.000Z`) });
      for (const { alert, why } of plan.clear) clear(store, alert, at, why);
      for (const f of plan.raise) raise(store, f, at);
    }
  });
}

/** The runaway alerts of a checkpoint of `jobId`: the words of one raised now whose rule parks a running job, or undefined. */
function alertRunaway(c: Pick<EngineContext, 'store' | 'clock'>, jobId: string, rules: RunawayAlertRule[]): string | undefined {
  const { store } = c;
  return store.tx(() => {
    const job = store.jobs.get(jobId);
    if (!job) return undefined;
    const open = store.usageAlerts.open().filter((a) => a.kind === 'runaway' && a.subject === `job:${jobId}`);
    if (!rules.some((r) => r.on) && open.length === 0) return undefined;
    const at = nowIso(c), day = at.slice(0, 10);
    const windows = new Map<number, WindowUse | undefined>();
    // Part 21: the job's last push, read only while a rule of calls with no push is on.
    const lastPushAt = rules.some((r) => r.on && r.metric === 'noPush') ? lastPushOf(store, jobId) : undefined;
    const useOf = (minutes: number): WindowUse | undefined => {
      if (!windows.has(minutes)) windows.set(minutes, readWindow(store, jobId, minutes, lastPushAt));
      return windows.get(minutes);
    };
    let parks: string | undefined;
    for (const rule of rules) {
      // A rule turned off reads nothing: planAlerts clears its open alerts.
      const e = runawayCrossings(rule, { job: { id: jobId, repo: job.source?.repo }, use: rule.on ? useOf(rule.windowMinutes) : undefined });
      const plan = planAlerts(rule, e, open, { now: at, lastClearedAt: (k) => store.usageAlerts.lastClearedAt(k), raisedToday: store.usageAlerts.raisedSince(rule.id, `${day}T00:00:00.000Z`) });
      for (const { alert, why } of plan.clear) clear(store, alert, at, why);
      for (const f of plan.raise) {
        const a = raise(store, f, at);
        if (a && rule.action === 'park' && parks === undefined && runningUnpaused(job)) parks = a.text;
      }
    }
    return parks;
  });
}

/**
 * Part 11: the waiting jobs an open runaway alert of a rule that holds holds, with why — a Decision's input, beside the
 * budget's holds. Reads the open alerts only while a job waits and a rule with the action `hold` is on.
 */
export function alertHeldOf(c: AlertContext, waiting: readonly Job[]): { jobId: JobId; reason: string }[] {
  if (waiting.length === 0) return [];
  const rules = alertRulesOf(c).filter((r): r is RunawayAlertRule => r.kind === 'runaway' && r.on && r.action === 'hold');
  if (rules.length === 0) return [];
  return runawayHolds(rules, c.store.usageAlerts.open(), waiting.map((j) => ({ id: j.id, repo: j.source?.repo })), nowIso(c));
}

const runningUnpaused = (job: Job): boolean => job.status === 'running' && !job.budgetPaused;

/** The job's use in the `minutes` that end at its last model call: its newest event, then the events of the window. */
function readWindow(store: UserStore, jobId: string, minutes: number, lastPushAt?: string): WindowUse | undefined {
  const [last] = store.usageEvents.list({ jobId, limit: 1 });
  if (!last) return undefined;
  const since = new Date(Date.parse(last.at ?? last.readAt) - minutes * 60_000).toISOString();
  return windowUseOf(store.usageEvents.list({ jobId, since, limit: RUNAWAY_WINDOW_CALLS }), minutes, lastPushAt);
}

/** Part 21: the times of the job's git pushes through the hopper, oldest first; the last is its last push. */
export const pushTimesOfJob = (store: UserStore, jobId: string): string[] => pushTimesOf(store.events.recent(PUSHES_READ, [...PROXY_PUSH_EVENTS], jobId));
const lastPushOf = (store: UserStore, jobId: string): string | undefined => pushTimesOfJob(store, jobId).at(-1);

/** Park the job as the budget pause does: marked, then parked by its run; the mark goes again when no run takes the park. */
function parkRunaway(c: Pick<EngineContext, 'store' | 'clock'>, jobId: string, why: string, park: (jobId: string) => boolean): void {
  const marked = c.store.tx(() => {
    const job = c.store.jobs.get(jobId);
    return job && runningUnpaused(job) ? c.store.jobs.update(jobId, { budgetPaused: { at: nowIso(c), ...jobSpend(c.store, jobId), why } }) : undefined;
  });
  if (!marked || park(jobId)) return;
  c.store.tx(() => { if (c.store.jobs.get(jobId)?.status === 'running') c.store.jobs.update(jobId, { budgetPaused: undefined }); });
  console.warn(`hopper: a runaway alert of job ${jobId} parks it, but no run here or elsewhere took the park`);
}

/**
 * The drift alerts of a checkpoint of `jobId`: each rule's window of the job's calls, against the routing policy that holds
 * now for the job's work and the user's price book.
 */
/** A drift rule's tests of a job's models (part 6; the preview's too, part 28): its routing policy now, and the price book on a call's day. */
export function driftTestsOf(c: AlertContext): (job: Job) => DriftTests {
  let book: ReturnType<typeof bookOfStore> | undefined;
  return (job) => {
    const guard = effectivePolicy({
      org: c.routingPolicy?.org(), user: c.store.settings.getRoutingPolicy(), userId: c.routingPolicy?.userId ?? '', now: c.clock.now(),
      work: { ...(job.source?.repo !== undefined ? { repo: job.source.repo } : {}), labels: job.source?.labels ?? [] },
    }).guard;
    const b = (book ??= bookOfStore(c.store));
    return { allowed: (m) => modelAllowed(guard, m), priced: (m, when) => b.priceOf(m, when) !== undefined };
  };
}

function alertDrift(c: AlertContext, jobId: string, rules: DriftAlertRule[]): void {
  const testsOf = driftTestsOf(c);
  let tests: DriftTests | undefined;
  alertWindows(c, jobId, rules, (rule, job, calls, j) => driftCrossings(rule, { job, calls, ...(tests ??= testsOf(j)) }));
}

/**
 * The alerts of the rules of one kind that look at a job's model calls in a window that ends at its last call (the newest
 * 500 at most, as the runaway rule reads them): each rule's crossings, then the plan. Reads only while one is on or one of
 * its kind's alerts is open for the job.
 */
function alertWindows<R extends UsageAlertRule & { windowMinutes: number }>(c: AlertContext, jobId: string, rules: R[], crossings: (rule: R, job: { id: string; repo?: string | undefined }, calls: UsageEvent[], j: Job) => RuleEvaluation): void {
  const { store } = c;
  const kind = rules[0]?.kind;
  store.tx(() => {
    const job = store.jobs.get(jobId);
    const open = store.usageAlerts.open().filter((a) => a.kind === kind && a.subject === `job:${jobId}`);
    if (!job || (!rules.some((r) => r.on) && open.length === 0)) return;
    const at = nowIso(c), day = at.slice(0, 10), repo = job.source?.repo;
    const [last] = store.usageEvents.list({ jobId, limit: 1 });
    for (const rule of rules) {
      const since = last && new Date(Date.parse(last.at ?? last.readAt) - rule.windowMinutes * 60_000).toISOString();
      // A rule turned off reads nothing: planAlerts clears its open alerts.
      const calls = rule.on && since ? windowCallsOf(store.usageEvents.list({ jobId, since, limit: RUNAWAY_WINDOW_CALLS }), rule.windowMinutes) : [];
      const e = crossings(rule, { id: jobId, repo }, calls, job);
      const plan = planAlerts(rule, e, open, { now: at, lastClearedAt: (k) => store.usageAlerts.lastClearedAt(k), raisedToday: store.usageAlerts.raisedSince(rule.id, `${day}T00:00:00.000Z`) });
      for (const { alert, why } of plan.clear) clear(store, alert, at, why);
      for (const f of plan.raise) raise(store, f, at);
    }
  });
}

/** How often the spike pass runs. */
export const SPIKES_EVERY_MS = 60_000;

/**
 * The spike pass: each spike rule's window that ends now against the median of the same window on the days before, by one
 * sum of the usage events per rule; a repository rule's of that repository's jobs only. Raises and clears the spike alerts;
 * an open one whose rule is gone clears. Never throws.
 */
export function alertSpikes(c: AlertContext): void {
  const { store } = c;
  try {
    const spikes = alertRulesOf(c).filter((r): r is SpikeAlertRule => r.kind === 'spike');
    // Part 22: a rule per job runs at the job's checkpoints, and its alerts clear there.
    const rules = spikes.filter((r) => r.per !== 'job');
    store.tx(() => {
      const open = store.usageAlerts.open().filter((a) => a.kind === 'spike' && !a.subject.startsWith('job:'));
      if (!rules.some((r) => r.on) && open.length === 0) return;
      const at = nowIso(c), day = at.slice(0, 10);
      for (const a of open) if (!spikes.some((r) => r.id === a.rule && r.per !== 'job')) clear(store, a, at, 'off');
      const repoJobs = new Map<string, string[]>();
      const jobsOf = (repo: string, since: string): string[] => {
        if (!repoJobs.has(repo)) {
          const ids = store.usageEvents.jobIds(since), jobs = store.jobs.getMany(ids);
          repoJobs.set(repo, ids.filter((id) => jobs.get(id)?.source?.repo === repo));
        }
        return repoJobs.get(repo)!;
      };
      for (const rule of rules) {
        const windows = spikeWindows(at, rule);
        // A rule turned off reads nothing: planAlerts clears its open alerts.
        const totals = !rule.on ? [] : store.usageEvents.windowTotals(windows, rule.scope.kind === 'repo' ? jobsOf(rule.scope.repo, windows.at(-1)!.from) : undefined);
        const plan = planAlerts(rule, spikeCrossings(rule, { totals }), open, { now: at, lastClearedAt: (k) => store.usageAlerts.lastClearedAt(k), raisedToday: store.usageAlerts.raisedSince(rule.id, `${day}T00:00:00.000Z`) });
        for (const { alert, why } of plan.clear) clear(store, alert, at, why);
        for (const f of plan.raise) raise(store, f, at);
      }
    });
  } catch (e) {
    console.warn(`hopper: the spike alerts could not be checked: ${(e as Error).message}`);
  }
}

/**
 * Part 13: send each open alert raised in its rule's quiet hours once they end (`usage_alert.quiet_ended`, which the outbound
 * channels send), unless a person acknowledged or snoozed it. Runs with the spike pass, each minute: one read of the open
 * alerts while a rule is on (a rule whose quiet hours were taken away still sends the alerts it raised in them). Never throws.
 */
export function alertQuietEnded(c: AlertContext): void {
  const { store } = c;
  try {
    const rules = alertRulesOf(c);
    if (!rules.some((r) => r.on)) return;
    store.tx(() => {
      const at = nowIso(c);
      for (const a of quietEnded(rules, store.usageAlerts.open(), at)) {
        if (!store.usageAlerts.update(a.id, { quietEndedAt: at })) continue;
        const { quiet: _quiet, ...data } = raisedData(a);
        store.events.append({ type: 'usage_alert.quiet_ended', ...(a.jobId && a.subject.startsWith('job:') ? { jobId: a.jobId } : {}), data: { ...data, raisedAt: a.raisedAt } });
      }
    });
  } catch (e) {
    console.warn(`hopper: the quiet usage alerts could not be sent: ${(e as Error).message}`);
  }
}
