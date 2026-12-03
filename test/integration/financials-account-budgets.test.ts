// The financials' account day budgets (issue #3022 part 8): GET /api/usage/financials `budgets` holds each usage source's
// account day budget (issue #2966) against what its account's jobs spent today, as the account day budget's reading counts
// it, with every token budget cap off. Real daemon and database.
import { afterEach, describe, expect, it } from 'vitest';
import type { FinancialsView } from '../../src/domain/financials.ts';
import type { SettableUsageSource } from '../../src/domain/ports.ts';
import { startTestApp, tempDbPath, type TestApp } from '../support/app.ts';

const apps: TestApp[] = [];
const cleanups: (() => void)[] = [];
afterEach(async () => {
  for (const a of apps.splice(0)) await a.stop();
  for (const c of cleanups.splice(0)) c();
});

/** A usage source whose account has a day budget of $3. */
const teamSource = (): SettableUsageSource => ({
  name: 'claude-team', poll: async () => [], set: () => [],
  state: () => ({ account: { service: 'claude', identity: 'team@example.com', detail: { machine: 'seat' } }, dayCostUsd: 3 }),
});

describe('the financials account day budgets (issue #3022 part 8)', () => {
  it('shows each account day budget against its account\'s spend today', async () => {
    const db = tempDbPath();
    cleanups.push(db.cleanup);
    const seat = teamSource();
    const a = await startTestApp({ dbPath: db.dbPath, seams: { levels: [], perUser: () => ({ fakeUsage: seat }) } });
    apps.push(a);
    const at = new Date().toISOString();
    const job = await a.pull({ op: 'echo' }, { title: 'Paint the shed', repo: 'octo/shed' });
    // 1M input tokens of claude-opus-5-5: $4 at list price, on the account; another account's spend does not count.
    const use = { models: [{ model: 'claude-opus-5-5', turns: 1, input: 1_000_000, output: 0, cacheRead: 0, cacheWrite: 0 }], first: at, last: at };
    a.user().store.tokenLedger.put(job.id, 's1', use, { readAt: at, account: 'team@example.com' });
    a.user().store.tokenLedger.put(job.id, 's2', use, { readAt: at, account: 'other@example.com' });

    const r = await a.api<FinancialsView>('GET', '/api/usage/financials?range=day&repo=other/repo');
    expect(r.status).toBe(200);
    // Whatever the range and filters, as the other budgets.
    expect(r.body.budgets).toEqual([{
      cap: 'accountDayCostUsd', window: 'day', key: 'claude-team', source: 'claude-team', account: 'team@example.com',
      period: at.slice(0, 10), unit: 'USD', limit: 3, used: 4, share: 4 / 3, reached: true,
    }]);
  });
});
