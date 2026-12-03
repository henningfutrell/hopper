// Usage alerts (issue #3023, part 18): the rogue prompt rule's `new` check over the real database. A job that runs a model
// or a harness that no call of the job's repository used in the days before the window raises one alert for each, not one
// per checkpoint. A baseline with too few calls raises nothing. The store reads the baseline's count and the models and
// harnesses it used in one statement.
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
  id: 'prompt-new', kind: 'prompt', on: true, severity: 'info', scope: { kind: 'all' }, check: 'new', windowMinutes: 60, baselineDays: 14,
  limit: 5, minimum: 1_000, cooldownMinutes: 60, dailyCap: 20,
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

type Call = Partial<UsageCall> & { id: string; at: string; harness?: string };
const add = (store: ReturnType<TestApp['user']>['store'], jobId: string, calls: Call[]): void => {
  store.usageEvents.add(calls.map(({ harness, ...c }) => ({ model: 'm-old', input: 1_000, output: 200, cacheRead: 0, cacheWrite: 0, ...c, jobId, session: 's', harness: harness ?? 'claude-code', source: 'log' as const, readAt: c.at })));
};
// Calls three days before, all of model m-old and harness claude-code.
const baseline = (n: number): Call[] => Array.from({ length: n }, (_, i) => ({ id: `b${i}`, at: `2026-11-29T0${i}:00:00.000Z` }));

describe('the new model or harness check (issue #3023, part 18)', () => {
  it('raises one alert for a new model and one for a new harness', async () => {
    const { a, store, baselineJob, job } = await boot();
    add(store, baselineJob, baseline(5));
    add(store, job, [{ id: 'w1', at: '2026-12-02T09:40:00.000Z' }, { id: 'w2', at: '2026-12-02T09:50:00.000Z', model: 'm-new', harness: 'h-new' }]);
    expect(store.usageEvents.seenBaseline(['m-old', 'm-new'], ['claude-code', 'h-new'], '2026-11-18T08:50:00.000Z', '2026-12-02T08:50:00.000Z'))
      .toEqual({ calls: 5, models: ['m-old'], harnesses: ['claude-code'] });
    expect(store.usageEvents.seenBaseline(['m-old'], ['claude-code'], '2026-11-18T08:50:00.000Z', '2026-12-02T08:50:00.000Z', [])).toEqual({ calls: 0, models: [], harnesses: [] });
    const c = { store, clock: { now: () => new Date(NOW) } };
    alertUsage(c, job, () => false);
    alertUsage(c, job, () => false);
    const raised = await a.events('types=usage_alert.raised');
    expect(raised).toHaveLength(2);
    expect(raised.map((e) => e.data)).toEqual(expect.arrayContaining([
      expect.objectContaining({ rule: 'prompt-new', check: 'new', harness: 'h-new', baselineDays: 14, baseline: 5, used: 1_200, unit: 'tokens' }),
      expect.objectContaining({ rule: 'prompt-new', check: 'new', model: 'm-new', baselineDays: 14, baseline: 5, used: 1_200, unit: 'tokens' }),
    ]));
    expect(raised.every((e) => e.jobId === job)).toBe(true);
  });

  it('raises nothing when the baseline has too few calls', async () => {
    const { a, store, baselineJob, job } = await boot();
    add(store, baselineJob, baseline(4));
    add(store, job, [{ id: 'w1', at: '2026-12-02T09:50:00.000Z', model: 'm-new', harness: 'h-new' }]);
    alertUsage({ store, clock: { now: () => new Date(NOW) } }, job, () => false);
    expect(await a.events('types=usage_alert.raised')).toEqual([]);
  });
});
