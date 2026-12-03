// The price book and billing modes (issue #3021): an admin adds a dated price and sets an account's billing mode; the
// token ledger's reads price each row at the price of its day and say both cost figures; a price that reprices kept
// spend needs `reprice`, and its event says so. Real daemon, the test executor; the ledger rows are put in place.
import { afterEach, describe, expect, it } from 'vitest';
import type { TokenRollupRow, TokenTotals } from '../../src/domain/token-usage.ts';
import type { UsagePricingView } from '../../src/domain/price-book.ts';
import { startTestApp, tempDbPath, type TestApp } from '../support/app.ts';

const apps: TestApp[] = [];
const cleanups: (() => void)[] = [];

async function boot(): Promise<TestApp> {
  const db = tempDbPath();
  cleanups.push(db.cleanup);
  const a = await startTestApp({ dbPath: db.dbPath });
  apps.push(a);
  return a;
}

afterEach(async () => {
  for (const a of apps.splice(0)) await a.stop();
  for (const c of cleanups.splice(0)) c();
});

const DAY_MS = 86_400_000;
const dayOf = (ms: number): string => new Date(ms).toISOString().slice(0, 10);
const PRICE = { model: 'claude-opus-5-5', provider: 'anthropic', input: 1, output: 2, cacheRead: 0.1, cacheWrite5m: 1.25, cacheWrite1h: 2 };

describe('the price book', () => {
  it('prices the ledger by day and account, and needs reprice for a price that changes kept spend', async () => {
    const a = await boot();
    const token = await a.login();
    const now = Date.now(), today = dayOf(now), lastWeek = new Date(now - 7 * DAY_MS).toISOString();
    const job = await a.pull({ op: 'echo' }, { title: 'Paint the shed', repo: 'owner/shed' });
    const use = (model: string) => ({ models: [{ model, turns: 1, input: 1_000_000, output: 0, cacheRead: 0, cacheWrite: 0 }], first: lastWeek, last: lastWeek });
    a.user().store.tokenLedger.put(job.id, 's1', use('claude-opus-5-5'), { readAt: lastWeek, account: 'key@example.com' });
    a.user().store.tokenLedger.put(job.id, 's2', use('gpt-9'), { readAt: lastWeek, account: 'max@example.com' });

    const first = await a.api<UsagePricingView>('GET', '/api/usage/pricing');
    expect(first.body.own).toEqual([]);
    expect(first.body.shipped.some((p) => p.model === 'claude-opus-5-5')).toBe(true);
    expect(first.body.unpriced).toEqual([{ model: 'gpt-9', tokens: 1_000_000, jobs: 1 }]);
    expect(first.body.accounts).toEqual([{ account: 'key@example.com', mode: 'subscription', from: 'default' }, { account: 'max@example.com', mode: 'subscription', from: 'default' }]);

    const before = await a.api<{ total: TokenTotals }>('GET', `/api/usage/tokens?job=${job.id}`);
    expect(before.body.total.cost).toEqual({ equivalentUsd: 4, billedUsd: 0, costKnown: false, unpricedTokens: 1_000_000 });

    // A price from today and an account's mode: kept spend keeps its price; the api-key account is billed.
    const accounts = [{ account: 'key@example.com', mode: 'api-key' }, { account: 'max@example.com', mode: 'subscription', seatFeeUsd: 200 }];
    const set = await a.ui<UsagePricingView>('/ui/api/usage/pricing', { prices: [{ ...PRICE, validFrom: today }], accounts }, { token });
    expect(set.status).toBe(200);
    expect(set.body.accounts).toEqual([{ account: 'key@example.com', mode: 'api-key', from: 'setting' }, { account: 'max@example.com', mode: 'subscription', seatFeeUsd: 200, from: 'setting' }]);
    const later = await a.api<{ total: TokenTotals; groups: TokenRollupRow[] }>('GET', `/api/usage/tokens?job=${job.id}&by=billing_mode`);
    expect(later.body.total.cost).toEqual({ equivalentUsd: 4, billedUsd: 4, costKnown: false, unpricedTokens: 1_000_000 });
    expect(later.body.groups.map((g) => [g.key, g.cost.billedUsd])).toEqual([['api-key', 4], ['subscription', 0]]);
    expect((await a.api<{ billingModes: string[] }>('GET', `/api/jobs/${job.id}/tokens`)).body.billingModes).toEqual(['api-key', 'subscription']);

    // A price from before today reprices kept spend: it needs reprice.
    const refused = await a.ui<{ error: string }>('/ui/api/usage/pricing', { prices: [{ ...PRICE, validFrom: dayOf(now - 30 * DAY_MS) }] }, { token });
    expect(refused.status).toBe(400);
    expect((await a.api<UsagePricingView>('GET', '/api/usage/pricing')).body.own).toEqual([{ ...PRICE, validFrom: today }]);
    const old = dayOf(now - 30 * DAY_MS);
    expect((await a.ui('/ui/api/usage/pricing', { prices: [{ ...PRICE, validFrom: old }], reprice: true }, { token })).status).toBe(200);
    const repriced = await a.api<{ total: TokenTotals }>('GET', `/api/usage/tokens?job=${job.id}`);
    expect(repriced.body.total.cost.equivalentUsd).toBe(1);
    const events = await a.events('types=usage_pricing.settings_changed');
    expect(events).toHaveLength(2);
    expect(events.map((e) => (e.data as { repriced?: unknown }).repriced)).toContainEqual([{ model: 'claude-opus-5-5', validFrom: old }]);
    expect((await a.ui('/ui/api/usage/pricing', {}, { token })).status).toBe(400);
  });

  it('prices a row\'s fast and batch parts as their calls on the job page and in every group (part 6)', async () => {
    const a = await boot();
    const at = new Date(Date.now() - DAY_MS).toISOString();
    const job = await a.pull({ op: 'echo' }, { title: 'Paint the fence', repo: 'owner/fence' });
    const M = 1_000_000, plain = { input: 0, output: M, cacheRead: 0, cacheWrite: 0 };
    const parts = [{ ...plain, serviceTier: 'batch' }, { ...plain, speed: 'fast' }];
    a.user().store.tokenLedger.put(job.id, 's1', { models: [{ model: 'claude-opus-5-5', turns: 3, input: 0, output: 3 * M, cacheRead: 0, cacheWrite: 0, parts }], first: at, last: at }, { readAt: at });
    expect(a.user().store.tokenLedger.list({ jobId: job.id })[0]?.parts).toEqual(parts);
    // Opus 5.5 output: 20 a million. Plain 20, fast 40, batch 10.
    expect((await a.api<{ total: TokenTotals }>('GET', `/api/jobs/${job.id}/tokens`)).body.total.cost.equivalentUsd).toBe(70);
    for (const by of ['day', 'model', 'project', 'user']) {
      const read = await a.api<{ total: TokenTotals; groups: TokenRollupRow[] }>('GET', `/api/usage/tokens?by=${by}`);
      expect(read.body.total.cost.equivalentUsd).toBe(70);
      expect(read.body.groups.reduce((s, g) => s + g.cost.equivalentUsd, 0)).toBe(70);
    }
  });
});
