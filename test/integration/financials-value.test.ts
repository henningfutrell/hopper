// The financials' subscription value (issue #3022 part 6): GET /api/usage/financials `value` holds each subscription seat's
// month against its fee (a seat with a fee and no spend as idle), the accounts billed by their tokens, and the seat
// thresholds an admin sets (POST /ui/api/financials-settings `seats`). Real daemon and database.
import { afterEach, describe, expect, it } from 'vitest';
import type { FinancialsView } from '../../src/domain/financials.ts';
import type { FinancialsSettings } from '../../src/domain/financials-settings.ts';
import { startTestApp, tempDbPath, type TestApp } from '../support/app.ts';

const apps: TestApp[] = [];
const cleanups: (() => void)[] = [];
afterEach(async () => {
  for (const a of apps.splice(0)) await a.stop();
  for (const c of cleanups.splice(0)) c();
});

describe('the financials subscription value (issue #3022 part 6)', () => {
  it('holds each seat against its fee, marks idle and heavy seats by the settings, and lists the billed accounts', async () => {
    const db = tempDbPath();
    cleanups.push(db.cleanup);
    const a = await startTestApp({ dbPath: db.dbPath });
    apps.push(a);
    const token = await a.login();
    const at = new Date().toISOString(), month = at.slice(0, 7);
    const job = await a.pull({ op: 'echo' }, { title: 'Paint the shed', repo: 'octo/shed' });
    const store = a.user().store;
    // 1M input tokens of claude-opus-5-5: $4 at list price.
    const use = { models: [{ model: 'claude-opus-5-5', turns: 1, input: 1_000_000, output: 0, cacheRead: 0, cacheWrite: 0 }], first: at, last: at };
    store.tokenLedger.put(job.id, 's1', use, { readAt: at, account: 'busy@example.com' });
    store.tokenLedger.put(job.id, 's2', use, { readAt: at, account: 'api@example.com' });
    store.settings.setUsagePricing({ prices: [], accounts: [
      { account: 'busy@example.com', mode: 'subscription', seatFeeUsd: 1 },
      { account: 'unused@example.com', mode: 'subscription', seatFeeUsd: 50 },
      { account: 'api@example.com', mode: 'api-key' },
    ] });

    const r = await a.api<FinancialsView>('GET', '/api/usage/financials?range=month&repo=other/repo');
    expect(r.status).toBe(200);
    const v = r.body.value;
    expect(v.months).toEqual([month]);
    expect(v.thresholds).toEqual({ idleValue: 0.5, heavyValue: 2 });
    // Of every account, whatever the filters: the repository filter names no job of these.
    expect(v.seats.map((s) => [s.account, s.use])).toEqual([['unused@example.com', 'idle'], ['busy@example.com', 'heavy']]);
    expect(v.seats[1]).toMatchObject({ month, equivalentUsd: 4, seatFeeUsd: 1, seatValue: 4, jobs: 1, tokens: 1_000_000 });
    expect(v.seats[0]).toMatchObject({ equivalentUsd: 0, seatFeeUsd: 50, seatValue: 0, paceValue: 0 });
    expect(v).toMatchObject({ idle: 1, heavy: 1 });
    expect(v.billed).toEqual([{ account: 'api@example.com', month, mode: 'api-key', equivalentUsd: 4, billedUsd: 4, tokens: 1_000_000, jobs: 1 }]);

    // An admin sets the thresholds; an idle value above the heavy one is refused.
    const bad = await a.ui('/ui/api/financials-settings', { seats: { idleValue: 3 } }, { token });
    expect(bad.status).toBe(400);
    const set = await a.ui<FinancialsSettings>('/ui/api/financials-settings', { seats: { heavyValue: 100 } }, { token });
    expect(set.status).toBe(200);
    expect(set.body.seats).toEqual({ idleValue: 0.5, heavyValue: 100 });
    expect((await a.events('types=financials.settings_changed'))[0]!.data).toMatchObject({ to: { seats: { idleValue: 0.5, heavyValue: 100 } } });
    const after = (await a.api<FinancialsView>('GET', '/api/usage/financials')).body.value;
    // The pace value of a $1 seat that spent $4 is 4 at the month's end and 124 on its first day of 31.
    const busy = after.seats.find((s) => s.account === 'busy@example.com')!;
    expect(after.thresholds.heavyValue).toBe(100);
    expect(busy.use).toBe(busy.paceValue! >= 100 ? 'heavy' : 'normal');
  });
});
