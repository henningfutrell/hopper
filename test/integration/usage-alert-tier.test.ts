// Usage alerts (issue #3023, part 19): the rogue prompt rule's `tier` check over the real database. A job that model
// routing sent to the cheap model, and that ran a model that costs more per input token, raises one alert for that model,
// not one per checkpoint, with the price multiple. A job routed to the strong model raises nothing.
import { afterEach, describe, expect, it } from 'vitest';
import { DEFAULT_MODEL_ROUTING } from '../../src/domain/model-routing.ts';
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
  id: 'prompt-tier', kind: 'prompt', on: true, severity: 'info', scope: { kind: 'all' }, check: 'tier', windowMinutes: 60,
  limit: 1.5, minimum: 1_000, cooldownMinutes: 60, dailyCap: 20,
};
const LONG = Array.from({ length: 12 }, (_, i) => `- [ ] step ${i}: change the module and its tests`).join('\n');

async function boot(): Promise<{ a: TestApp; store: ReturnType<TestApp['user']>['store'] }> {
  const db = tempDbPath();
  cleanups.push(db.cleanup);
  const a = await startTestApp({ dbPath: db.dbPath });
  apps.push(a);
  const { store } = a.user();
  store.settings.setUsageAlerts({ rules: [RULE] });
  store.settings.setModelRouting({ ...DEFAULT_MODEL_ROUTING, on: true, executors: ['scripted'], strong: { model: 'opus', jobTokens: 0, jobCostUsd: 0 } });
  return { a, store };
}

type Call = Partial<UsageCall> & { id: string; at: string };
const add = (store: ReturnType<TestApp['user']>['store'], jobId: string, calls: Call[]): void => {
  store.usageEvents.add(calls.map((c) => ({ model: 'claude-sonnet-5-5', input: 1_000, output: 200, cacheRead: 0, cacheWrite: 0, ...c, jobId, session: 's', harness: 'claude-code', source: 'log' as const, readAt: c.at })));
};
const WINDOW: Call[] = [
  { id: 'w1', at: '2026-12-02T09:40:00.000Z' },
  { id: 'w2', at: '2026-12-02T09:45:00.000Z', model: 'claude-opus-5-5' },
  { id: 'w3', at: '2026-12-02T09:50:00.000Z', model: 'claude-haiku-5-5' },
];

describe('the model above the tier check (issue #3023, part 19)', () => {
  it('raises one alert for a model above a cheap job\'s tier', async () => {
    const { a, store } = await boot();
    const job = await a.pull({ op: 'echo' }, { title: 'Fix a typo', body: 'One word is wrong.', repo: 'owner/a' });
    expect(job.spec.modelRoute).toMatchObject({ choice: 'cheap', model: 'sonnet' });
    add(store, job.id, WINDOW.map((c) => ({ ...c, id: `${job.id}-${c.id}` })));
    const c = { store, clock: { now: () => new Date(NOW) } };
    alertUsage(c, job.id, () => false);
    alertUsage(c, job.id, () => false);
    const raised = await a.events('types=usage_alert.raised');
    expect(raised.map((e) => e.data)).toEqual([
      expect.objectContaining({ rule: 'prompt-tier', check: 'tier', model: 'claude-opus-5-5', routedModel: 'sonnet', threshold: 1.5, used: 2, unit: 'ratio', repo: 'owner/a' }),
    ]);
    expect(raised[0]!.jobId).toBe(job.id);
  });

  it('raises nothing for a job routed to the strong model', async () => {
    const { a, store } = await boot();
    const job = await a.pull({ op: 'echo' }, { title: 'Split the store', body: LONG, repo: 'owner/a' });
    expect(job.spec.modelRoute).toMatchObject({ choice: 'strong' });
    add(store, job.id, WINDOW.map((c) => ({ ...c, id: `${job.id}-${c.id}` })));
    alertUsage({ store, clock: { now: () => new Date(NOW) } }, job.id, () => false);
    expect(await a.events('types=usage_alert.raised')).toEqual([]);
  });
});
