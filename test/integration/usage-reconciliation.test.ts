// Reconciliation (issue #3021 part 3): GET /api/usage/reconciliation puts the ledger's cost of each usage-based account and
// day beside the Analytics API's daily report. Real daemon and database; the ledger and daily rows are put in place.
import { afterEach, describe, expect, it } from 'vitest';
import type { UsageReconciliation } from '../../src/domain/usage-reconciliation.ts';
import { startTestApp, tempDbPath, type TestApp } from '../support/app.ts';

const apps: TestApp[] = [];
const cleanups: (() => void)[] = [];

afterEach(async () => {
  for (const a of apps.splice(0)) await a.stop();
  for (const c of cleanups.splice(0)) c();
});

const DAY_MS = 86_400_000;
const dayOf = (ms: number): string => new Date(ms).toISOString().slice(0, 10);

describe('reconciliation', () => {
  it('answers each usage-based account and day: the ledger, the report and the difference', async () => {
    const db = tempDbPath();
    cleanups.push(db.cleanup);
    const a = await startTestApp({ dbPath: db.dbPath });
    apps.push(a);
    const now = Date.now(), yesterday = dayOf(now - DAY_MS), at = `${yesterday}T12:00:00.000Z`;
    const job = await a.pull({ op: 'echo' }, { title: 'Paint the shed', repo: 'owner/shed' });
    const use = { models: [{ model: 'claude-opus-5-5', turns: 1, input: 1_000_000, output: 0, cacheRead: 0, cacheWrite: 0 }], first: at, last: at };
    const store = a.user().store;
    store.tokenLedger.put(job.id, 's1', use, { readAt: at, account: 'ent@example.com' });
    store.tokenLedger.put(job.id, 's2', use, { readAt: at, account: 'max@example.com' });
    store.dailyUsage.keep([{ account: 'ent@example.com', date: yesterday, costCents: 350, tokens: { input: 1_000_000, output: 0, cacheRead: 0, cacheCreation: 0 }, sessions: 1, commits: 0, pullRequests: 0, linesAdded: 0, linesRemoved: 0, toolActions: { accepted: 0, rejected: 0 } }], dayOf(now - 90 * DAY_MS));

    const r = await a.api<UsageReconciliation>('GET', '/api/usage/reconciliation?days=7');
    expect(r.status).toBe(200);
    expect(r.body.to).toBe(yesterday);
    expect(r.body.accounts).toEqual(['ent@example.com']);
    expect(r.body.rows).toEqual([{ account: 'ent@example.com', date: yesterday, ledgerUsd: 4, reportUsd: 3.5, differenceUsd: 0.5, ledgerTokens: 1_000_000, reportTokens: 1_000_000, costKnown: true, unpricedTokens: 0 }]);
    expect(r.body.total).toEqual({ ledgerUsd: 4, reportUsd: 3.5, differenceUsd: 0.5 });
    expect((await a.api('GET', '/api/usage/reconciliation?days=0')).status).toBe(400);
  });
});
