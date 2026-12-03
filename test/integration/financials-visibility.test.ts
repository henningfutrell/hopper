// Who sees per-user figures (issue #3022 part 13, design.md "Financials" and "What an admin sees"): each user reads the
// financials of their own jobs only, in the API as in the view, whatever `by`; the instance admin reads the spend of every
// user only as a total (GET /api/instance `spend`), nothing named. Real daemon and database.
import { afterEach, describe, expect, it } from 'vitest';
import type { FinancialsView } from '../../src/domain/financials.ts';
import type { InstanceTotals } from '../../src/domain/types.ts';
import { startTestApp, tempDbPath, type TestApp } from '../support/app.ts';

let t: TestApp | undefined;
let cleanup: (() => void) | undefined;
afterEach(async () => {
  await t?.stop();
  t = undefined;
  cleanup?.();
});

const session = (token: string) => ({ 'x-hopper-session': token });
const use = (model: string, input: number, output: number) => ({ model, turns: 1, input, output, cacheRead: 0, cacheWrite: 0 });
const DAY = 86_400_000;

describe('who sees per-user financials (issue #3022 part 13)', () => {
  it('each user reads only their own rows; the instance admin reads the spend of all only as a total', async () => {
    const db = tempDbPath();
    cleanup = db.cleanup;
    const a = t = await startTestApp({ dbPath: db.dbPath });
    const admin = await a.login();
    const added = await a.ui<{ links: string[] }>('/ui/api/users', { action: 'add', name: 'Bea' }, { token: admin });
    const code = /#login=([0-9a-f]{64})$/.exec(added.body.links[0]!)![1]!;
    await a.addThisMachine('bea');
    const bea = await a.loginWith(code);

    const mine = await a.pull({}, { repo: 'octo/shed', number: 1, title: 'Paint the shed' });
    const hers = await a.pull({}, { repo: 'octo/barn', number: 2, title: 'Fix the barn' }, 'bea');
    const now = Date.now(), at = (ms: number) => new Date(ms).toISOString();
    a.user().store.tokenLedger.put(mine.id, 's1', { models: [use('claude-opus-5-5', 1000, 2000)], last: at(now - 1000) }, { readAt: at(now) });
    a.user('bea').store.tokenLedger.put(hers.id, 's2', { models: [use('claude-opus-5-5', 3000, 9000)], last: at(now - 1000) }, { readAt: at(now) });
    // Some weeks ago: last month or before, never this month.
    const old = new Date(Date.UTC(new Date(now).getUTCFullYear(), new Date(now).getUTCMonth(), 1) - 2 * DAY).getTime();
    a.user('bea').store.tokenLedger.put(hers.id, 's0', { models: [use('claude-opus-5-5', 100, 100)], last: at(old) }, { readAt: at(old) });

    const of = async (token: string, q: string) => (await a.api<FinancialsView>('GET', `/api/usage/financials?range=month&${q}`, undefined, session(token))).body;
    const adminView = await of(admin, 'by=user'), beaView = await of(bea, 'by=user');
    expect(adminView.total.tokens).toBe(3000);
    expect(beaView.total.tokens).toBe(12_000);
    for (const by of ['user', 'repo', 'job', 'account']) {
      expect(JSON.stringify(await of(admin, `by=${by}`))).not.toMatch(new RegExp(`${hers.id}|octo/barn|Fix the barn`));
      expect(JSON.stringify(await of(bea, `by=${by}`))).not.toMatch(new RegExp(`${mine.id}|octo/shed|Paint the shed`));
    }
    // A drill down to the other user's job finds none.
    expect((await of(admin, `by=job&key=${hers.id}`)).jobs).toEqual([]);

    const r = await a.api<InstanceTotals>('GET', '/api/instance', undefined, session(admin));
    expect(r.status).toBe(200);
    const spend = r.body.spend;
    expect(spend.current).toMatchObject({ month: at(now).slice(0, 7), tokens: 15_000, jobs: 2, costKnown: true });
    expect(spend.current.equivalentUsd).toBeCloseTo(adminView.total.cost.equivalentUsd + beaView.total.cost.equivalentUsd, 12);
    expect(spend.current.billedUsd).toBe(0);
    expect(spend.previous).toMatchObject({ month: at(old).slice(0, 7), tokens: 200, jobs: 1 });
    expect(JSON.stringify(r.body)).not.toMatch(new RegExp(`${mine.id}|${hers.id}|octo/|\\bbea\\b|Bea|Paint|Fix the`));
    // Only the instance admin reads it.
    expect((await a.api('GET', '/api/instance', undefined, session(bea))).status).toBe(403);
  });
});
