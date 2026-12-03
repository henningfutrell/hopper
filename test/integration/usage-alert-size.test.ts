// Usage alerts (issue #3023, part 17): the rogue prompt rule's `size` check over the real database. A job whose largest
// prompt in the window is far above the usual size — the median context of the calls in the days before the window, of
// the jobs of the job's repository, every job's when it has none — raises one alert, not one per checkpoint. A baseline
// with too few calls raises nothing. The store reads the baseline's count and median in one statement.
import { afterEach, describe, expect, it } from 'vitest';
import { PROMPT_SIZE_BASELINE_CALLS, type PromptAlertRule } from '../../src/domain/usage-alert-prompt.ts';
import type { UsageCall } from '../../src/domain/usage-events.ts';
import { alertUsage } from '../../src/engine/usage-alerts.ts';
import { startTestApp, tempDbPath, type TestApp } from '../support/app.ts';

const apps: TestApp[] = [];
const cleanups: (() => void)[] = [];

afterEach(async () => {
  for (const a of apps.splice(0)) await a.stop();
  for (const c of cleanups.splice(0)) c();
});

const NOW = Date.parse('2026-12-02T10:00:00.000Z');
const RULE: PromptAlertRule = {
  id: 'prompt-size', kind: 'prompt', on: true, severity: 'info', scope: { kind: 'all' }, check: 'size', windowMinutes: 60, baselineDays: 14,
  limit: 4, minimum: 5_000, cooldownMinutes: 60, dailyCap: 20,
};

async function boot(): Promise<{ a: TestApp; store: ReturnType<TestApp['user']>['store']; baselineJob: string; job: string }> {
  const db = tempDbPath();
  cleanups.push(db.cleanup);
  const a = await startTestApp({ dbPath: db.dbPath });
  apps.push(a);
  const { store } = a.user();
  store.settings.setUsageAlerts({ rules: [RULE] });
  return { a, store, baselineJob: (await a.pull({ op: 'echo' })).id, job: (await a.pull({ op: 'echo' })).id };
}

const add = (store: ReturnType<TestApp['user']>['store'], jobId: string, calls: (Partial<UsageCall> & { id: string; at: string })[]): void => {
  store.usageEvents.add(calls.map((c) => ({ model: 'm-a', input: 1_000, output: 200, cacheRead: 0, cacheWrite: 0, ...c, jobId, session: 's', harness: 'claude-code', source: 'log' as const, readAt: c.at })));
};
// Calls three days before: contexts of 1,000 tokens, and one of 1,400 (the median stays 1,000).
const baseline = (n: number): (Partial<UsageCall> & { id: string; at: string })[] =>
  Array.from({ length: n }, (_, i) => ({ id: `b${i}`, at: `2026-11-29T0${i % 10}:${String(i).padStart(2, '0')}:00.000Z`, ...(i === 0 ? { cacheRead: 400 } : {}) }));

describe('the size check (issue #3023, part 17)', () => {
  it('raises one alert for a prompt far above the usual size', async () => {
    const { a, store, baselineJob, job } = await boot();
    add(store, baselineJob, baseline(PROMPT_SIZE_BASELINE_CALLS));
    add(store, job, [{ id: 'w1', at: '2026-12-02T09:40:00.000Z', input: 2_000 }, { id: 'w2', at: '2026-12-02T09:50:00.000Z', input: 6_000, cacheRead: 4_000 }]);
    expect(store.usageEvents.contextBaseline('2026-11-18T09:50:00.000Z', '2026-12-02T08:50:00.000Z')).toEqual({ calls: PROMPT_SIZE_BASELINE_CALLS, median: 1_000 });
    expect(store.usageEvents.contextBaseline('2026-11-18T09:50:00.000Z', '2026-12-02T08:50:00.000Z', [])).toEqual({ calls: 0, median: 0 });
    const c = { store, clock: { now: () => new Date(NOW) } };
    alertUsage(c, job, () => false);
    alertUsage(c, job, () => false);
    const raised = await a.events('types=usage_alert.raised');
    expect(raised).toHaveLength(1);
    expect(raised[0]!.jobId).toBe(job);
    expect(raised[0]!.data).toMatchObject({ rule: 'prompt-size', kind: 'prompt', check: 'size', baselineDays: 14, baseline: 1_000, used: 10, cap: 4, unit: 'ratio' });
  });

  it('raises nothing when the baseline has too few calls', async () => {
    const { a, store, baselineJob, job } = await boot();
    add(store, baselineJob, baseline(PROMPT_SIZE_BASELINE_CALLS - 1));
    add(store, job, [{ id: 'w1', at: '2026-12-02T09:50:00.000Z', input: 50_000 }]);
    alertUsage({ store, clock: { now: () => new Date(NOW) } }, job, () => false);
    expect(await a.events('types=usage_alert.raised')).toEqual([]);
  });
});
