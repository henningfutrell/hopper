// Value metrics (issue #3021 part 4): GET /api/usage/value gives each account's and billing mode's spend per calendar month,
// against the seat fee, per seat and per merged pull request. Real daemon and database; the ledger rows, the billing setting
// and a merge are put in place.
import { afterEach, describe, expect, it } from 'vitest';
import type { UsageValue } from '../../src/domain/usage-value.ts';
import { startTestApp, tempDbPath, type TestApp } from '../support/app.ts';

const apps: TestApp[] = [];
const cleanups: (() => void)[] = [];

afterEach(async () => {
  for (const a of apps.splice(0)) await a.stop();
  for (const c of cleanups.splice(0)) c();
});

describe('value metrics', () => {
  it('answers this month per account and per mode: both costs, the seat value, per seat and per merged pull request', async () => {
    const db = tempDbPath();
    cleanups.push(db.cleanup);
    const a = await startTestApp({ dbPath: db.dbPath });
    apps.push(a);
    const now = new Date(), month = now.toISOString().slice(0, 7), at = now.toISOString();
    const job = await a.pull({ op: 'echo' }, { title: 'Paint the shed', repo: 'owner/shed' });
    const use = { models: [{ model: 'claude-opus-5-5', turns: 1, input: 1_000_000, output: 0, cacheRead: 0, cacheWrite: 0 }], first: at, last: at };
    const store = a.user().store;
    store.tokenLedger.put(job.id, 's1', use, { readAt: at, account: 'max@example.com' });
    store.settings.setUsagePricing({ prices: [], accounts: [{ account: 'max@example.com', mode: 'subscription', seatFeeUsd: 100 }] });
    store.events.append({ type: 'job.pull_request_merged', jobId: job.id, data: { pullRequest: 'https://github.com/owner/shed/pull/1', part: false } });

    const r = await a.api<UsageValue>('GET', '/api/usage/value?months=1');
    expect(r.status).toBe(200);
    expect(r.body.months).toEqual([month]);
    expect(r.body.accounts).toEqual([{
      account: 'max@example.com', month, mode: 'subscription', equivalentUsd: 4, billedUsd: 0, costKnown: true, unpricedTokens: 0, tokens: 1_000_000, jobs: 1,
      seatFeeUsd: 100, seatValue: 0.04, mergedPullRequests: 1, perMergedPullRequest: { equivalentUsd: 4, billedUsd: 0 },
    }]);
    expect(r.body.modes).toEqual([{
      mode: 'subscription', month, equivalentUsd: 4, billedUsd: 0, costKnown: true, unpricedTokens: 0, tokens: 1_000_000, jobs: 1, seats: 1, perSeatUsd: 4,
      seatFeesUsd: 100, seatValue: 0.04, mergedPullRequests: 1, perMergedPullRequest: { equivalentUsd: 4, billedUsd: 0 },
    }]);
    expect((await a.api('GET', '/api/usage/value?months=0')).status).toBe(400);
    expect((await a.api('GET', '/api/usage/value?months=13')).status).toBe(400);
  });
});
