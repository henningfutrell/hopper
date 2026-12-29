// The financials over 90 days (issue #3022 part 14): the acceptance asks that the view loads 90 days of data within a few
// seconds. A store with a busy instance's 180 days (the range and the period before) — 9,000 jobs, two sessions each, a
// merged pull request for every third job — answers GET /api/usage/financials for a custom range of 90 days, and the same
// with `by=job`, within the bound. The rows are read whole, with no rollup. Real daemon and database.
import { afterEach, describe, expect, it } from 'vitest';
import type { FinancialsView } from '../../src/domain/financials.ts';
import { startTestApp, tempDbPath, type TestApp } from '../support/app.ts';

const apps: TestApp[] = [];
const cleanups: (() => void)[] = [];
afterEach(async () => {
  for (const a of apps.splice(0)) await a.stop();
  for (const c of cleanups.splice(0)) c();
});

const DAY = 86_400_000;
const JOBS = 9000;
/** The bound: "a few seconds". */
const BOUND_MS = 5000;
const REPOS = ['octo/shed', 'octo/barn', 'octo/mill', 'octo/yard', 'octo/pond'];
const MODELS = ['claude-opus-5-5', 'claude-sonnet-5-5', 'claude-haiku-4-5'];
const use = (model: string, n: number) => ({ model, turns: 3, input: 1000 + n, output: 2000 + n, cacheRead: 50_000, cacheWrite: 4000 });

describe('the financials over 90 days (issue #3022 part 14)', () => {
  it('answer a custom range of 90 days within a few seconds, with no rollup', { timeout: 300_000 }, async () => {
    const db = tempDbPath();
    cleanups.push(db.cleanup);
    const a = await startTestApp({ dbPath: db.dbPath });
    apps.push(a);
    const store = a.user().store, now = Date.now();
    store.tx(() => {
      for (let i = 0; i < JOBS; i++) {
        const repo = REPOS[i % REPOS.length]!;
        const job = store.jobs.create({ executor: 'test', payload: {} }, 50, { source: 'github', kind: 'github', key: `https://github.com/${repo}/issues/${i}`, repo, number: i, title: `Work ${i}` });
        // A job of the past: ended, so the engine has no work on it.
        store.jobs.update(job.id, { status: 'cancelled' });
        // Spread over the 180 days before now.
        const last = new Date(now - ((i * 180 * DAY) / JOBS) - 60_000).toISOString();
        store.tokenLedger.put(job.id, `s${i}a`, { models: [use(MODELS[i % 3]!, i)], last }, { readAt: last, account: `seat${i % 4}@example.test` });
        store.tokenLedger.put(job.id, `s${i}b`, { models: [use(MODELS[(i + 1) % 3]!, i)], last }, { readAt: last, account: `seat${i % 4}@example.test` });
        if (i % 3 === 0) store.events.append({ type: 'job.pull_request_merged', jobId: job.id, data: { pullRequest: `https://github.com/${repo}/pull/${i}`, part: false } });
      }
    });
    // The seed holds the event loop for seconds; the engine's timers then catch up. Time the read on a daemon at rest: wait
    // until a health read answers at once, so the bound measures the financials and not the seed's backlog.
    for (let i = 0; i < 200; i++) {
      const at = performance.now();
      await a.api('GET', '/api/health');
      if (performance.now() - at < 50) break;
    }
    const to = new Date(now).toISOString().slice(0, 10), from = new Date(now - 89 * DAY).toISOString().slice(0, 10);
    for (const by of ['repo', 'job']) {
      const started = performance.now();
      const r = await a.api<FinancialsView>('GET', `/api/usage/financials?range=custom&from=${from}&to=${to}&by=${by}`);
      const took = performance.now() - started;
      expect(r.status).toBe(200);
      expect(r.body.rows.length).toBeGreaterThan(0);
      expect(r.body.unitTokens.all?.count).toBeGreaterThan(1000);
      expect(took, `by ${by} over 90 days: ${Math.round(took)} ms`).toBeLessThan(BOUND_MS);
    }
  });

  it('the token ledger reads the rows of many jobs in one call, in parts, as one read a job would', async () => {
    const db = tempDbPath();
    cleanups.push(db.cleanup);
    const a = await startTestApp({ dbPath: db.dbPath });
    apps.push(a);
    const store = a.user().store, at = new Date().toISOString();
    const ids = Array.from({ length: 1200 }, (_, i) => `job-${i}`);
    store.tx(() => { for (const id of ids) store.tokenLedger.put(id, 's', { models: [use('claude-opus-5-5', 1)], last: at }, { readAt: at }); });
    const wanted = [...ids.slice(0, 700), 'job-1100', 'job-none'];
    const many = store.tokenLedger.list({ jobIds: wanted });
    expect(many.map((e) => e.jobId).sort()).toEqual(wanted.filter((id) => id !== 'job-none').sort());
    expect(many.find((e) => e.jobId === 'job-3')).toEqual(store.tokenLedger.list({ jobId: 'job-3' })[0]);
    expect(store.tokenLedger.list({ jobIds: [] })).toEqual([]);
  });
});
