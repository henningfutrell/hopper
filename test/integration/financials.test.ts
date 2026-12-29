// The financials (issue #3022 part 1): GET /api/usage/financials reads the token ledger over a range, per group, against
// the period before, in tokens; its rows reconcile with each other and with GET /api/usage/tokens; `key` drills down to the
// jobs of a row; the tokens per merged pull request count the merged pull requests; `format=csv` exports the rows. Real daemon and database.
import { afterEach, describe, expect, it } from 'vitest';
import type { FinancialsView } from '../../src/domain/financials.ts';
import type { TokenTotals } from '../../src/domain/token-usage.ts';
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

const DAY = 86_400_000;
const use = (model: string, input: number, output: number) => ({ model, turns: 1, input, output, cacheRead: 0, cacheWrite: 0 });

describe('GET /api/usage/financials (issue #3022)', () => {
  it('sums the range per group, reconciled with the token ledger, drills down to the jobs and exports CSV', async () => {
    const a = await boot();
    const shed = await a.pull({}, { repo: 'octo/shed', number: 1, title: 'Paint the shed' });
    const barn = await a.pull({}, { repo: 'octo/barn', number: 2, title: 'Fix the barn' });
    const now = Date.now();
    const at = (ms: number) => new Date(ms).toISOString();
    const ledger = a.user().store.tokenLedger;
    ledger.put(shed.id, 's1', { models: [use('claude-opus-5-5', 1000, 2000), use('claude-haiku-4-5', 500, 500)], last: at(now - 1000) }, { readAt: at(now), account: 'one@example.test' });
    ledger.put(barn.id, 's2', { models: [use('claude-opus-5-5', 3000, 9000)], last: at(now - 2000) }, { readAt: at(now), account: 'two@example.test' });
    // Eight days ago: in the week before, not this week.
    ledger.put(shed.id, 's0', { models: [use('claude-opus-5-5', 100, 100)], last: at(now - 8 * DAY) }, { readAt: at(now - 8 * DAY) });
    a.user().store.events.append({ type: 'job.pull_request_merged', jobId: shed.id, data: { pullRequest: 'https://github.com/octo/shed/pull/1', part: false } });

    const week = await a.api<FinancialsView>('GET', '/api/usage/financials?range=week');
    expect(week.status).toBe(200);
    const v = week.body;
    expect(v.rows.map((r) => [r.key, r.jobs])).toEqual([['octo/barn', 1], ['octo/shed', 1]]);
    expect(v.rows.reduce((s, r) => s + r.tokens, 0)).toBe(v.total.tokens);
    expect(v.total.tokens).toBe(1000 + 2000 + 500 + 500 + 3000 + 9000);
    expect(v.total).not.toHaveProperty('costUsd');
    expect(v.rows.find((r) => r.key === 'octo/shed')!.previousTokens).toBe(200);
    expect(v.total).toMatchObject({ previousTokens: 200 });
    expect(v.total.forecast).toMatchObject({ method: 'run_rate', days: 7, usedTokens: v.total.tokens });

    // By model and by account, the same range sums to the same total; and the token ledger agrees.
    for (const by of ['model', 'account', 'day']) {
      const rows = (await a.api<FinancialsView>('GET', `/api/usage/financials?range=week&by=${by}`)).body.rows;
      expect(rows.reduce((s, r) => s + r.tokens, 0)).toBe(v.total.tokens);
    }
    const ledgerTotal = (await a.api<{ total: TokenTotals }>('GET', `/api/usage/tokens?since=${encodeURIComponent(v.range.from)}`)).body.total;
    expect(ledgerTotal.input + ledgerTotal.output + ledgerTotal.cacheRead + ledgerTotal.cacheWrite).toBe(v.total.tokens);

    // The tokens of a merged pull request: one merged, every row of its job, of any time.
    expect(v.unitTokens.all).toMatchObject({ key: 'all', count: 1, mean: 1000 + 2000 + 500 + 500 + 200 });

    // A row's jobs.
    const drill = (await a.api<FinancialsView>('GET', '/api/usage/financials?range=week&by=model&key=claude-opus-5-5')).body.jobs!;
    expect(drill.map((j) => [j.jobId, j.repo, j.title])).toEqual([[barn.id, 'octo/barn', 'Fix the barn'], [shed.id, 'octo/shed', 'Paint the shed']]);
    expect(drill.map((j) => j.tokens)).toEqual([12000, 3000]);

    // A filter.
    expect((await a.api<FinancialsView>('GET', '/api/usage/financials?range=week&repo=octo/shed')).body.rows.map((r) => r.key)).toEqual(['octo/shed']);

    const csv = await fetch(`${a.url}/api/usage/financials?range=week&format=csv`);
    expect(csv.status).toBe(200);
    expect(csv.headers.get('content-type')).toMatch(/^text\/csv/);
    const lines = (await csv.text()).trim().split('\n');
    expect(lines[0]).toMatch(/^key,jobs,tokens,/);
    expect(lines.slice(1).map((l) => l.split(',')[0])).toEqual(['octo/barn', 'octo/shed']);
  });

  it('refuses a custom range with no dates, dates on another range, and an end before its start', async () => {
    const a = await boot();
    expect((await a.api('GET', '/api/usage/financials?range=custom')).status).toBe(400);
    expect((await a.api('GET', '/api/usage/financials?from=2026-11-01&to=2026-11-30')).status).toBe(400);
    expect((await a.api('GET', '/api/usage/financials?range=custom&from=2026-11-30&to=2026-11-01')).status).toBe(400);
    expect((await a.api('GET', '/api/usage/financials?by=person')).status).toBe(400);
    const ok = await a.api<FinancialsView>('GET', '/api/usage/financials?range=custom&from=2026-11-01&to=2026-11-30');
    expect(ok.status).toBe(200);
    expect(ok.body).toMatchObject({ range: { range: 'custom', days: 30 }, rows: [], unitTokens: { rows: [] }, oversized: [], cacheShifts: [] });
    expect(ok.body).not.toHaveProperty('routing');
    expect(ok.body).not.toHaveProperty('value');
  });
});
