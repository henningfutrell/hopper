// Usage alerts (issue #3023, part 16): the rogue prompt rule's `reasoning` check over the real database. A job whose calls of
// a model used reasoning tokens, where that model's calls in the baseline — the days before the window, of the jobs of the
// job's repository, every job's when it has none — used none, raises one alert per model, not one per checkpoint. A model
// that used reasoning in the baseline too raises nothing. The store counts a model's baseline calls in one statement.
import { afterEach, describe, expect, it } from 'vitest';
import type { PromptAlertRule } from '../../src/domain/usage-alert-prompt.ts';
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
  id: 'prompt-reasoning', kind: 'prompt', on: true, severity: 'info', scope: { kind: 'all' }, check: 'reasoning', windowMinutes: 60, baselineDays: 14,
  limit: 3, minimum: 1_000, cooldownMinutes: 60, dailyCap: 20,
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
  store.usageEvents.add(calls.map((c) => ({ model: 'm-a', input: 100, output: 2_000, cacheRead: 0, cacheWrite: 0, ...c, jobId, session: 's', harness: 'claude-code', source: 'log' as const, readAt: c.at })));
};
// Four calls of m-a three days before, with no reasoning: the baseline.
const BASELINE = [1, 2, 3, 4].map((i) => ({ id: `b${i}`, at: `2026-11-29T0${i}:00:00.000Z` }));

describe('the reasoning check (issue #3023, part 16)', () => {
  it('raises one alert for a model that used reasoning tokens where its baseline used none', async () => {
    const { a, store, baselineJob, job } = await boot();
    add(store, baselineJob, BASELINE);
    add(store, job, [{ id: 'w1', at: '2026-12-02T09:40:00.000Z', reasoning: 700 }, { id: 'w2', at: '2026-12-02T09:50:00.000Z', reasoning: 600 }]);
    expect(store.usageEvents.modelBaseline(['m-a', 'm-b'], '2026-11-18T09:50:00.000Z', '2026-12-02T08:50:00.000Z')).toEqual([{ model: 'm-a', calls: 4, reasoningCalls: 0 }]);
    const c = { store, clock: { now: () => new Date(NOW) } };
    alertUsage(c, job, () => false);
    alertUsage(c, job, () => false);
    const raised = await a.events('types=usage_alert.raised');
    expect(raised).toHaveLength(1);
    expect(raised[0]!.jobId).toBe(job);
    expect(raised[0]!.data).toMatchObject({ rule: 'prompt-reasoning', kind: 'prompt', check: 'reasoning', model: 'm-a', baselineDays: 14, baseline: 4, used: 1_300, cap: 1_000, unit: 'tokens' });
  });

  it('raises nothing when the baseline used reasoning too, or has too few calls', async () => {
    const { a, store, baselineJob, job } = await boot();
    add(store, baselineJob, [...BASELINE.slice(0, 3), { id: 'b4', at: '2026-11-29T04:00:00.000Z', reasoning: 50 }]);
    add(store, job, [{ id: 'w1', at: '2026-12-02T09:50:00.000Z', reasoning: 5_000 }, { id: 'w2', at: '2026-12-02T09:55:00.000Z', model: 'm-b', reasoning: 5_000 }]);
    alertUsage({ store, clock: { now: () => new Date(NOW) } }, job, () => false);
    expect(await a.events('types=usage_alert.raised')).toEqual([]);
  });
});
