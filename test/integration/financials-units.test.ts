// The work units (issue #3022 part 11): an admin names them in the financials settings, and GET /api/usage/financials costs
// each one done in the range — a pull request merged, a job finished, an issue closed —, maybe only of some kinds of work,
// with the query's filters. Real daemon and database.
import { afterEach, describe, expect, it } from 'vitest';
import type { FinancialsView } from '../../src/domain/financials.ts';
import type { FinancialsSettings } from '../../src/domain/financials-settings.ts';
import { estimatedCostUsd } from '../../src/domain/token-usage.ts';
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

const use = (input: number) => ({ model: 'claude-opus-5-5', turns: 1, input, output: 0, cacheRead: 0, cacheWrite: 0 });
const usd = (input: number): number => estimatedCostUsd('claude-opus-5-5', { input, output: 0, cacheRead: 0, cacheWrite: 0 })!;
const UNITS = [
  { name: 'Merged', outcome: 'pull_request_merged', kinds: [] },
  { name: 'Reports', outcome: 'job_finished', kinds: ['research'] },
  { name: 'Issues closed', outcome: 'issue_closed', kinds: [] },
];

describe('the work units (issue #3022 part 11)', () => {
  it('an admin names them; the financials cost each unit done in the range, with the filters', async () => {
    const a = await boot();
    const token = await a.login();
    expect((await a.api<FinancialsView>('GET', '/api/usage/financials')).body.workUnits).toEqual([]);

    const r = await a.ui<FinancialsSettings>('/ui/api/financials-settings', { workUnits: UNITS }, { token });
    expect(r.status).toBe(200);
    expect(r.body.workUnits).toEqual(UNITS);
    expect((await a.events('types=financials.settings_changed'))[0]!.data).toMatchObject({ to: { workUnits: UNITS } });

    const shed = await a.pull({}, { repo: 'octo/shed', number: 1, title: 'Paint the shed' });
    const store = a.user().store, at = new Date().toISOString();
    const source = (n: number) => ({ source: 'github', kind: 'github', key: `https://github.com/octo/barn/issues/${n}`, repo: 'octo/barn', number: n });
    const report = store.jobs.create({ executor: 'test', payload: {}, research: true }, 50, source(2));
    const code = store.jobs.create({ executor: 'test', payload: {} }, 50, source(3));
    store.tokenLedger.put(shed.id, 's1', { models: [use(1000)], last: at }, { readAt: at });
    store.tokenLedger.put(report.id, 's2', { models: [use(3000)], last: at }, { readAt: at });
    store.tokenLedger.put(code.id, 's3', { models: [use(5000)], last: at }, { readAt: at });
    store.events.append({ type: 'job.pull_request_merged', jobId: shed.id, data: { pullRequest: 'https://github.com/octo/shed/pull/1', part: false } });
    store.events.append({ type: 'job.finished', jobId: report.id, data: { result: 'done' } });
    store.events.append({ type: 'job.finished', jobId: code.id, data: { result: 'done' } });
    store.events.append({ type: 'work_item.issue_closed', data: { key: shed.source!.key, via: 'delivery' } });

    const v = (await a.api<FinancialsView>('GET', '/api/usage/financials')).body;
    expect(v.workUnits.map((u) => [u.name, u.count, u.tokens])).toEqual([['Merged', 1, 1000], ['Reports', 1, 3000], ['Issues closed', 1, 1000]]);
    expect(v.workUnits[1]!.costUsd).toBeCloseTo(usd(3000));
    expect(v.workUnits[1]!.spread).toMatchObject({ count: 1, meanTokens: 3000 });
    // The repo filter keeps only the units done by that repository's jobs.
    const barn = (await a.api<FinancialsView>('GET', '/api/usage/financials?repo=octo/barn')).body;
    expect(barn.workUnits.map((u) => [u.name, u.count])).toEqual([['Merged', 0], ['Reports', 1], ['Issues closed', 0]]);
    expect(barn.workUnits[0]).not.toHaveProperty('spread');

    // A name twice, or an outcome that is not one, is refused.
    expect((await a.ui('/ui/api/financials-settings', { workUnits: [UNITS[0], { ...UNITS[1], name: 'merged' }] }, { token })).status).toBe(400);
    expect((await a.ui('/ui/api/financials-settings', { workUnits: [{ name: 'Shipped', outcome: 'release' }] }, { token })).status).toBe(400);
    // An empty list takes them away.
    expect((await a.ui<FinancialsSettings>('/ui/api/financials-settings', { workUnits: [] }, { token })).body.workUnits).toEqual([]);
  });
});
