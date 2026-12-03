// Usage alerts (issue #3023, part 14): the reconciliation rule over the real database. The pass compares the token ledger's
// cost of each usage-based account and UTC day with the Analytics API's daily report, raises one alert for a day the ledger
// is over the report by more than the rule's share, not one per pass, clears it when the numbers agree again, and runs at
// most once in its interval (checked on a fake store, apart from the daemon's own engine tick). The alert and its event hold a short hash of the account, never its email.
import { afterEach, describe, expect, it } from 'vitest';
import type { UserStore } from '../../src/domain/ports.ts';
import type { DailyUsage } from '../../src/domain/usage.ts';
import { accountLabel } from '../../src/domain/usage-alert-reconcile.ts';
import { RECONCILE_EVERY_MS, alertReconcile } from '../../src/engine/usage-alert-reconcile.ts';
import { startTestApp, tempDbPath, type TestApp } from '../support/app.ts';

const apps: TestApp[] = [];
const cleanups: (() => void)[] = [];

afterEach(async () => {
  for (const a of apps.splice(0)) await a.stop();
  for (const c of cleanups.splice(0)) c();
});

const RULE = { id: 'reconcile', kind: 'reconcile', on: true, severity: 'info', scope: { kind: 'all' }, share: 10, minimum: 1, days: 7, direction: 'above', cooldownMinutes: 0, dailyCap: 20 };
const NOW = Date.parse('2026-12-02T10:00:00.000Z');
const YESTERDAY = '2026-12-01';
const report = (costCents: number): DailyUsage => ({ account: 'ent@example.com', date: YESTERDAY, costCents, tokens: { input: 1_000_000, output: 0, cacheRead: 0, cacheCreation: 0 }, sessions: 1, commits: 0, pullRequests: 0, linesAdded: 0, linesRemoved: 0, toolActions: { accepted: 0, rejected: 0 } });

describe('the reconciliation alerts (issue #3023, part 14)', () => {
  it('raise one alert for a day the ledger is over the report, and clear it when the report agrees', async () => {
    const db = tempDbPath();
    cleanups.push(db.cleanup);
    const a = await startTestApp({ dbPath: db.dbPath });
    apps.push(a);
    const token = await a.login();
    expect((await a.ui('/ui/api/usage-alerts/rules', { rules: [RULE] }, { token })).status).toBe(200);
    const job = await a.pull({ op: 'echo' });
    const { store } = a.user();
    const at = `${YESTERDAY}T12:00:00.000Z`;
    // 1,000,000 input tokens of claude-opus-5-5: $4.00 on the ledger; the report says $2.00.
    store.tokenLedger.put(job.id, 's1', { models: [{ model: 'claude-opus-5-5', turns: 1, input: 1_000_000, output: 0, cacheRead: 0, cacheWrite: 0 }], first: at, last: at }, { readAt: at, account: 'ent@example.com' });
    store.dailyUsage.keep([report(200)], '2026-09-01');
    const c = { store, clock: { now: () => new Date(NOW) } };

    alertReconcile(c, 0);
    alertReconcile(c, 0);
    const raised = await a.events('types=usage_alert.raised');
    expect(raised).toHaveLength(1);
    expect(raised[0]!.jobId).toBeUndefined();
    expect(raised[0]!.data).toMatchObject({ rule: 'reconcile', kind: 'reconcile', subject: `account:${accountLabel('ent@example.com')}`, period: YESTERDAY, threshold: 10, used: 4, cap: 2, unit: 'USD' });
    expect(JSON.stringify(raised[0])).not.toContain('example.com');
    expect(JSON.stringify(store.usageAlerts.open())).not.toContain('example.com');

    // The report agrees now: the alert clears.
    store.dailyUsage.keep([report(400)], '2026-09-01');
    alertReconcile(c, 0);
    expect((await a.events('types=usage_alert.cleared'))[0]!.data).toMatchObject({ rule: 'reconcile', why: 'under' });
    expect(store.usageAlerts.open()).toEqual([]);
  });

  it('runs at most once in its interval, and again when the clock went back', () => {
    // A store that counts the reads of the rules, the pass's first read: the daemon's own engine never sees it.
    let reads = 0, now = NOW;
    const store = { settings: { getUsageAlerts: () => { reads += 1; return { rules: [] }; } }, usageAlerts: { open: () => [] }, tx: <T>(f: () => T): T => f() };
    const c = { store: store as unknown as UserStore, clock: { now: () => new Date(now) } };
    alertReconcile(c);
    now += RECONCILE_EVERY_MS - 1;
    alertReconcile(c);
    expect(reads).toBe(1);
    now += 1;
    alertReconcile(c);
    expect(reads).toBe(2);
    now -= 60_000;
    alertReconcile(c);
    expect(reads).toBe(3);
  });

  it('clears an open alert when its rule is taken away', async () => {
    const db = tempDbPath();
    cleanups.push(db.cleanup);
    const a = await startTestApp({ dbPath: db.dbPath });
    apps.push(a);
    const token = await a.login();
    expect((await a.ui('/ui/api/usage-alerts/rules', { rules: [RULE] }, { token })).status).toBe(200);
    const job = await a.pull({ op: 'echo' });
    const { store } = a.user();
    const at = `${YESTERDAY}T12:00:00.000Z`;
    store.tokenLedger.put(job.id, 's1', { models: [{ model: 'claude-opus-5-5', turns: 1, input: 1_000_000, output: 0, cacheRead: 0, cacheWrite: 0 }], first: at, last: at }, { readAt: at, account: 'ent@example.com' });
    store.dailyUsage.keep([report(200)], '2026-09-01');
    const c = { store, clock: { now: () => new Date(NOW) } };
    alertReconcile(c, 0);
    expect(store.usageAlerts.open()).toHaveLength(1);
    expect((await a.ui('/ui/api/usage-alerts/rules', { rules: [] }, { token })).status).toBe(200);
    alertReconcile(c, 0);
    expect(store.usageAlerts.open()).toEqual([]);
    expect((await a.events('types=usage_alert.cleared'))[0]!.data).toMatchObject({ rule: 'reconcile', why: 'off' });
  });
});
