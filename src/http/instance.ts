// GET /api/instance (issues #221 and #241, design.md "What an admin sees"): the totals across every user —
// users, jobs not ended by status, open questions, lanes, jobs ended in the last day, usage readings summed
// per unit and usage window, the spend of this month and the month before (issue #3022 part 13) — never one user's share and nothing named. An instance read: the hopper's admin (issue #240),
// or loopback without one (as GET /api/users). A helper run (issue #3362, `isHelperRun`) is no job: no job total counts it.
import type { FastifyInstance } from 'fastify';
import type { Clock } from '../domain/ports.ts';
import { financialRange } from '../domain/financials.ts';
import { isHelperRun } from '../domain/helper-runs.ts';
import { monthSpendOfStore } from '../engine/financials.ts';
import { addSpend, ENDED_STATUSES, IN_FLIGHT_STATUSES, type InstanceSpend, type InstanceTotals, type UsageReading, type UsageTotal } from '../domain/types.ts';
import { assertInstanceRead, type InstanceAdmin } from './instance-admin.ts';
import type { Tenants } from './tenants.ts';

const DAY_MS = 86_400_000;

/** Readings summed per unit and usage window, in the order each pair first appears. */
export function usageTotals(readings: readonly UsageReading[]): UsageTotal[] {
  const totals = new Map<string, UsageTotal>();
  for (const r of readings) {
    const key = JSON.stringify([r.unit, r.window ?? null]);
    const t = totals.get(key) ?? { unit: r.unit, ...(r.window !== undefined ? { window: r.window } : {}), used: 0, limit: 0, readings: 0 };
    t.used += r.used;
    t.limit += r.limit;
    t.readings++;
    totals.set(key, t);
  }
  return [...totals.values()];
}

const noSpend = (from: string): InstanceSpend => ({ month: from.slice(0, 7), tokens: 0, equivalentUsd: 0, billedUsd: 0, costKnown: true, jobs: 0 });

export async function instanceTotals(tenants: Pick<Tenants, 'list' | 'user'>, now: Date): Promise<InstanceTotals> {
  const users = tenants.list();
  const since = now.getTime() - DAY_MS;
  const totals: InstanceTotals = {
    users: users.length,
    jobs: Object.fromEntries(IN_FLIGHT_STATUSES.map((s) => [s, 0])) as InstanceTotals['jobs'],
    questions: { open: 0 },
    lanes: { busy: 0, total: 0 },
    endedLastDay: Object.fromEntries(ENDED_STATUSES.map((s) => [s, 0])) as InstanceTotals['endedLastDay'],
    usage: [],
    spend: { current: noSpend(financialRange('month', now)!.from), previous: noSpend(financialRange('month', now)!.previous.from) },
  };
  const readings: UsageReading[] = [];
  for (const u of users) {
    const parts = tenants.user(u.id);
    if (!parts) continue;
    const { store } = parts;
    for (const j of store.jobs.list({ status: [...IN_FLIGHT_STATUSES] })) if (!isHelperRun(j)) totals.jobs[j.status as keyof InstanceTotals['jobs']]++;
    for (const j of store.jobs.list({ status: [...ENDED_STATUSES] })) {
      if (j.finishedAt !== undefined && Date.parse(j.finishedAt) >= since && !isHelperRun(j)) totals.endedLastDay[j.status as keyof InstanceTotals['endedLastDay']]++;
    }
    totals.questions.open += store.questions.list({ status: ['open'] }).length;
    const lanes = store.lanes.list();
    totals.lanes.total += lanes.length;
    totals.lanes.busy += lanes.filter((l) => l.jobId !== undefined).length;
    readings.push(...(await parts.engine.getUsageReport()).readings);
    const spend = monthSpendOfStore(store, now);
    totals.spend = { current: addSpend(totals.spend.current, spend.current), previous: addSpend(totals.spend.previous, spend.previous) };
  }
  totals.usage = usageTotals(readings);
  return totals;
}

export function instanceRoutes(app: FastifyInstance, o: { tenants: Pick<Tenants, 'list' | 'user'>; clock: Clock; instanceAdmin: InstanceAdmin }): void {
  app.get('/api/instance', async (req): Promise<InstanceTotals> => {
    assertInstanceRead(req, o.instanceAdmin, 'read the instance totals');
    return instanceTotals(o.tenants, o.clock.now());
  });
}
