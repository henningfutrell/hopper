// Usage alerts at a checkpoint (issue #3023, design.md "Usage alerts"): after a checkpoint keeps a running job's token use,
// and before the budget pause looks at it, each budget alert rule looks at the job's budget, the day's and its repository's
// day; it raises an alert at each share it reaches (`usage_alert.raised`, on the job's timeline for the job's own budget) and
// clears the open ones the numbers no longer hold (`usage_alert.cleared`). Reads the ledger only while a budget is on or an
// alert of the job's subjects is open. Never throws: an alert is a notice, never the reason a checkpoint fails.
import { randomUUID } from 'node:crypto';
import { daySpendOf, spendOf, tokenBudgetOf } from '../domain/token-budget.ts';
import { sumTokenUse } from '../domain/token-usage.ts';
import { budgetCrossings, planAlerts, usageAlertsOf, type UsageAlert, type UsageAlertClearWhy, type UsageAlertFacts } from '../domain/usage-alerts.ts';
import type { UserStore } from '../domain/ports.ts';
import { capsOf } from './token-budget.ts';
import { nowIso, type EngineContext } from './context.ts';

const anyCap = (caps: object): boolean => Object.values(caps).some((v) => typeof v === 'number' && v > 0);

const raisedData = (a: UsageAlert) => ({
  alertId: a.id, rule: a.rule, kind: a.kind, severity: a.severity, budget: a.budget, subject: a.subject, period: a.period,
  threshold: a.threshold, used: a.used, cap: a.cap, unit: a.unit, ...(a.repo ? { repo: a.repo } : {}), text: a.text,
});

function clear(store: UserStore, a: UsageAlert, at: string, why: UsageAlertClearWhy): void {
  if (!store.usageAlerts.clear(a.id, at, why)) return;
  store.events.append({ type: 'usage_alert.cleared', ...(a.jobId ? { jobId: a.jobId } : {}), data: { alertId: a.id, rule: a.rule, subject: a.subject, why } });
}

function raise(store: UserStore, facts: UsageAlertFacts, at: string): void {
  const a = store.usageAlerts.raise(facts, randomUUID(), at);
  if (!a) return;
  store.events.append({ type: 'usage_alert.raised', ...(a.jobId && a.subject.startsWith('job:') ? { jobId: a.jobId } : {}), data: raisedData(a) });
}

/** Raise and clear the budget alerts a checkpoint of `jobId` calls for. */
export function alertBudgets(c: Pick<EngineContext, 'store' | 'clock'>, jobId: string): void {
  const { store } = c;
  try {
    store.tx(() => {
      const job = store.jobs.get(jobId);
      if (!job) return;
      const at = nowIso(c), day = at.slice(0, 10);
      const rules = usageAlertsOf(store.settings.getUsageAlerts()).rules.filter((r) => r.kind === 'budget');
      const user = tokenBudgetOf(store.settings.getTokenBudget()), own = capsOf(store, job);
      const repo = job.source?.repo;
      const subjects = [`job:${jobId}`, 'day', ...(repo ? [`repo:${repo}`] : [])];
      const open = store.usageAlerts.open().filter((a) => subjects.includes(a.subject));
      // A rule taken away: its open alerts of these subjects clear.
      for (const a of open) if (!rules.some((r) => r.id === a.rule)) clear(store, a, at, 'off');
      if (!anyCap(user) && !anyCap(own) && !open.some((a) => rules.some((r) => r.id === a.rule))) return;
      const entries = store.tokenLedger.list({ since: `${day}T00:00:00.000Z` });
      const jobs = store.jobs.getMany([...new Set(entries.map((e) => e.jobId))]);
      const dayUse = daySpendOf(entries, day, (id) => jobs.get(id)?.source?.repo);
      const spent = spendOf(sumTokenUse(store.tokenLedger.list({ jobId })));
      const from = job.budgetFrom;
      const spend = { tokens: spent.tokens - (from?.tokens ?? 0), costUsd: spent.costUsd - (from?.costUsd ?? 0) };
      for (const rule of rules) {
        const e = budgetCrossings(rule, { job: { id: jobId, repo, spend, caps: own }, day: dayUse, caps: user });
        const plan = planAlerts(rule, e, open, { now: at, lastClearedAt: (k) => store.usageAlerts.lastClearedAt(k), raisedToday: store.usageAlerts.raisedSince(rule.id, `${day}T00:00:00.000Z`) });
        for (const { alert, why } of plan.clear) clear(store, alert, at, why);
        for (const f of plan.raise) raise(store, f, at);
      }
    });
  } catch (e) {
    console.warn(`hopper: the usage alerts of job ${jobId} could not be checked: ${(e as Error).message}`);
  }
}
