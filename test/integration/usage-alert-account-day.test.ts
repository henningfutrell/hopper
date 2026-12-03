// Usage alerts (issue #3023, part 15): the budget alert rule looks at each usage source's account day budget (issue #2966)
// over the real database. A checkpoint raises one alert at each share of the account's day budget it reaches, not one per
// checkpoint, a higher share takes its place, and it clears when the cap is turned off. The alert and its event hold a
// short hash of the account, never its email.
import { afterEach, describe, expect, it } from 'vitest';
import type { UsageSourceState } from '../../src/domain/usage.ts';
import { accountLabel } from '../../src/domain/usage-alert-reconcile.ts';
import { alertUsage } from '../../src/engine/usage-alerts.ts';
import { startTestApp, tempDbPath, type TestApp } from '../support/app.ts';

const apps: TestApp[] = [];
const cleanups: (() => void)[] = [];

afterEach(async () => {
  for (const a of apps.splice(0)) await a.stop();
  for (const c of cleanups.splice(0)) c();
});

const NOW = Date.parse('2026-12-02T10:00:00.000Z');
const DAY = '2026-12-02';
const ACCOUNT = 'max@example.com';

describe('the account day budget alerts (issue #3023, part 15)', () => {
  it('raise once at each share of an account\'s day budget, and clear when the cap is turned off', async () => {
    const db = tempDbPath();
    cleanups.push(db.cleanup);
    const a = await startTestApp({ dbPath: db.dbPath });
    apps.push(a);
    const job = await a.pull({ op: 'echo' });
    const { store } = a.user();
    let state: UsageSourceState = { dayCostUsd: 10, account: { service: 'claude', identity: ACCOUNT, detail: { machine: 'm' } } };
    const c = { store, clock: { now: () => new Date(NOW) }, usage: () => [{ name: 'claude-m', poll: async () => [], state: () => state }] };
    // 1,000,000 input tokens of claude-opus-5-5: $4.00 of the account's $10.00, then $8.00.
    const spend = (session: string): void => {
      const at = `${DAY}T09:00:00.000Z`;
      store.tokenLedger.put(job.id, session, { models: [{ model: 'claude-opus-5-5', turns: 1, input: 1_000_000, output: 0, cacheRead: 0, cacheWrite: 0 }], first: at, last: at }, { readAt: at, account: ACCOUNT });
    };
    spend('s1');
    alertUsage(c, job.id, () => false);
    expect(store.usageAlerts.open()).toEqual([]);

    spend('s2');
    alertUsage(c, job.id, () => false);
    alertUsage(c, job.id, () => false);
    const subject = `account:${accountLabel(ACCOUNT)}`;
    const raised = await a.events('types=usage_alert.raised');
    expect(raised).toHaveLength(1);
    expect(raised[0]!.jobId).toBeUndefined();
    expect(raised[0]!.data).toMatchObject({ rule: 'budget', kind: 'budget', budget: 'accountDayCostUsd', subject, period: DAY, threshold: 80, used: 8, cap: 10, unit: 'USD' });
    expect(JSON.stringify(raised)).not.toContain('example.com');
    expect(JSON.stringify(store.usageAlerts.open())).not.toContain('example.com');

    // A lower cap: 100% takes the place of 80%.
    state = { ...state, dayCostUsd: 8 };
    alertUsage(c, job.id, () => false);
    expect(store.usageAlerts.open().map((x) => [x.subject, x.threshold])).toEqual([[subject, 100]]);
    expect((await a.events('types=usage_alert.cleared'))[0]!.data).toMatchObject({ subject, why: 'superseded' });

    // The cap turned off: the open alert clears.
    const { dayCostUsd: _, ...off } = state;
    state = off;
    alertUsage(c, job.id, () => false);
    expect(store.usageAlerts.open()).toEqual([]);
    expect((await a.events('types=usage_alert.cleared')).map((e) => (e.data as { why: string }).why).sort()).toEqual(['superseded', 'under']);
  });
});
