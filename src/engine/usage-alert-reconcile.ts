// The reconciliation pass (issue #3023, part 14, design.md "Usage alerts"): each reconciliation rule compares the token
// ledger's cost of each usage-based account and UTC day of its last `days` with the Analytics API's daily report (issue
// #3021's reconciliation), and raises and clears its alerts. The report covers whole past days and is read once a day, so the
// pass runs at most once in RECONCILE_EVERY_MS, with the spike pass, on the host that holds its lease. It reads the ledger
// and the daily usage only while a reconciliation rule is on or one of its alerts is open. Never throws.
import { dailyUsageRange } from '../domain/daily-usage.ts';
import { planAlerts, usageAlertsOf } from '../domain/usage-alerts.ts';
import { reconcileCrossings, type ReconcileAlertRule } from '../domain/usage-alert-reconcile.ts';
import { reconcileUsage } from '../domain/usage-reconciliation.ts';
import type { UserStore } from '../domain/ports.ts';
import { nowIso, type EngineContext } from './context.ts';
import { clear, raise } from './usage-alerts.ts';
import { pricingOfStore } from './usage-pricing.ts';

/** How often the reconciliation pass runs at most. */
export const RECONCILE_EVERY_MS = 60 * 60_000;

/** When the pass last ran for a store. */
const lastRun = new WeakMap<UserStore, number>();

/** The reconciliation pass, unless it ran for this store less than `every` milliseconds before now (a clock that went back runs it). */
export function alertReconcile(c: Pick<EngineContext, 'store' | 'clock'>, every = RECONCILE_EVERY_MS): void {
  const { store } = c;
  const now = c.clock.now().getTime(), last = lastRun.get(store);
  if (last !== undefined && now >= last && now - last < every) return;
  lastRun.set(store, now);
  try {
    const all = usageAlertsOf(store.settings.getUsageAlerts()).rules;
    const rules = all.filter((r): r is ReconcileAlertRule => r.kind === 'reconcile');
    store.tx(() => {
      const open = store.usageAlerts.open().filter((a) => a.kind === 'reconcile');
      if (!rules.some((r) => r.on) && open.length === 0) return;
      const at = nowIso(c), day = at.slice(0, 10);
      for (const a of open) if (!rules.some((r) => r.id === a.rule)) clear(store, a, at, 'off');
      const range = dailyUsageRange(c.clock.now(), Math.max(1, ...rules.filter((r) => r.on).map((r) => r.days)));
      const daily = store.dailyUsage.since(range.from);
      const recon = reconcileUsage(daily.length === 0 ? [] : store.tokenLedger.list({ since: `${range.from}T00:00:00.000Z` }), daily, pricingOfStore(store), range);
      for (const rule of rules) {
        const e = reconcileCrossings(rule, recon);
        // An open alert of an account no longer reconciled clears too: its base is looked at, with no crossing.
        const bases = [...new Set([...e.bases, ...open.filter((a) => a.rule === rule.id).map((a) => a.base)])];
        const plan = planAlerts(rule, { bases, crossings: e.crossings }, open, { now: at, lastClearedAt: (k) => store.usageAlerts.lastClearedAt(k), raisedToday: store.usageAlerts.raisedSince(rule.id, `${day}T00:00:00.000Z`) });
        for (const { alert, why } of plan.clear) clear(store, alert, at, why);
        for (const f of plan.raise) raise(store, f, at);
      }
    });
  } catch (e) {
    console.warn(`hopper: the reconciliation alerts could not be checked: ${(e as Error).message}`);
  }
}
