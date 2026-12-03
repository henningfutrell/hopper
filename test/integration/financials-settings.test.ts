// The financials' settings (issue #3022 part 4): GET /api/financials-settings, an admin's POST /ui/api/financials-settings
// (an event), and GET /api/usage/financials taking the default range and the forecast method from them. Real daemon and
// database.
import { afterEach, describe, expect, it } from 'vitest';
import type { FinancialsView } from '../../src/domain/financials.ts';
import { DEFAULT_FINANCIALS_SETTINGS, type FinancialsSettings } from '../../src/domain/financials-settings.ts';
import { startTestApp, tempDbPath, type TestApp } from '../support/app.ts';

const apps: TestApp[] = [];
const cleanups: (() => void)[] = [];
afterEach(async () => {
  for (const a of apps.splice(0)) await a.stop();
  for (const c of cleanups.splice(0)) c();
});

async function boot(): Promise<TestApp> {
  const db = tempDbPath();
  cleanups.push(db.cleanup);
  const a = await startTestApp({ dbPath: db.dbPath });
  apps.push(a);
  return a;
}

const use = (input: number, output: number) => ({ model: 'claude-opus-5-5', turns: 1, input, output, cacheRead: 0, cacheWrite: 0 });

describe('the financials settings (issue #3022 part 4)', () => {
  it('reads the defaults; an admin changes them, the change is an event, and the financials follow them', async () => {
    const a = await boot();
    const token = await a.login();
    expect((await a.api('GET', '/api/financials-settings')).body).toEqual(DEFAULT_FINANCIALS_SETTINGS);
    expect((await a.api<FinancialsView>('GET', '/api/usage/financials')).body).toMatchObject({ range: { range: 'month' }, settings: DEFAULT_FINANCIALS_SETTINGS });

    const r = await a.ui<FinancialsSettings>('/ui/api/financials-settings', { defaultRange: 'week', forecast: 'trailing_average', trailingDays: 3, columns: ['tokens', 'costUsd'], decimals: 3 }, { token });
    expect(r.status).toBe(200);
    const to = { ...DEFAULT_FINANCIALS_SETTINGS, defaultRange: 'week', forecast: 'trailing_average', trailingDays: 3, columns: ['tokens', 'costUsd'], decimals: 3 };
    expect(r.body).toEqual(to);
    expect((await a.api('GET', '/api/financials-settings')).body).toEqual(to);
    expect((await a.events('types=financials.settings_changed'))[0]!.data).toMatchObject({ from: DEFAULT_FINANCIALS_SETTINGS, to });

    const shed = await a.pull({}, { repo: 'octo/shed', number: 1, title: 'Paint the shed' });
    const now = Date.now();
    a.user().store.tokenLedger.put(shed.id, 's1', { models: [use(1000, 2000)], last: new Date(now - 1000).toISOString() }, { readAt: new Date(now).toISOString() });
    const v = (await a.api<FinancialsView>('GET', '/api/usage/financials')).body;
    expect(v.range.range).toBe('week');
    expect(v.total.forecast).toMatchObject({ method: 'trailing_average', trailingDays: 3, trailingUsd: v.total.costUsd });
    expect(v.rows[0]!.forecast).toMatchObject({ method: 'trailing_average', trailingDays: 3 });
    // A range the query names wins over the default.
    expect((await a.api<FinancialsView>('GET', '/api/usage/financials?range=day')).body.range.range).toBe('day');
  });

  it('refuses a bad value, an empty change and a person who is no admin', async () => {
    const a = await boot();
    const token = await a.login();
    expect((await a.ui('/ui/api/financials-settings', { trailingDays: 0 }, { token })).status).toBe(400);
    expect((await a.ui('/ui/api/financials-settings', { columns: ['nope'] }, { token })).status).toBe(400);
    expect((await a.ui('/ui/api/financials-settings', { other: 1 }, { token })).status).toBe(400);
    expect((await a.ui('/ui/api/financials-settings', {}, { token })).status).toBe(400);
    expect((await a.ui('/ui/api/financials-settings', { decimals: 1 })).status).toBe(403);
    // Part 9: a code that is not a known currency, or a rate not above 0.
    expect((await a.ui('/ui/api/financials-settings', { currency: { code: 'QQQ' } }, { token })).status).toBe(400);
    expect((await a.ui('/ui/api/financials-settings', { currency: { perUsd: 0 } }, { token })).status).toBe(400);
  });

  it('keeps the currency (part 9): the view reads it, and the API still answers US dollars', async () => {
    const a = await boot();
    const token = await a.login();
    const shed = await a.pull({}, { repo: 'octo/shed', number: 1, title: 'Paint the shed' });
    const now = Date.now();
    a.user().store.tokenLedger.put(shed.id, 's1', { models: [use(1000, 2000)], last: new Date(now - 1000).toISOString() }, { readAt: new Date(now).toISOString() });
    const before = (await a.api<FinancialsView>('GET', '/api/usage/financials')).body;
    const r = await a.ui<FinancialsSettings>('/ui/api/financials-settings', { currency: { code: 'EUR', perUsd: 0.5 } }, { token });
    expect(r.status).toBe(200);
    expect(r.body.currency).toEqual({ code: 'EUR', perUsd: 0.5 });
    expect((await a.ui<FinancialsSettings>('/ui/api/financials-settings', { currency: { perUsd: 0.92 } }, { token })).body.currency).toEqual({ code: 'EUR', perUsd: 0.92 });
    expect((await a.events('types=financials.settings_changed')).map((e) => (e.data as { to: FinancialsSettings }).to.currency))
      .toEqual([{ code: 'EUR', perUsd: 0.5 }, { code: 'EUR', perUsd: 0.92 }]);
    const v = (await a.api<FinancialsView>('GET', '/api/usage/financials')).body;
    expect(v.settings.currency).toEqual({ code: 'EUR', perUsd: 0.92 });
    expect(before.total.costUsd).toBeGreaterThan(0);
    expect(v.total.costUsd).toBe(before.total.costUsd);
  });
});
