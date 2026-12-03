// Usage alerts (issue #3023, part 22): the spike rule per job over the real database. At a checkpoint, a job whose tokens
// per minute in the window are far above the usual minute — the median use of a job's minute with use, of the jobs of the
// job's repository in the days before the window — raises one alert on the job, not one per checkpoint, and clears when
// its rate goes back. The scope spike pass does not touch it. The store reads the baseline in one statement.
import { afterEach, describe, expect, it } from 'vitest';
import type { SpikeAlertRule } from '../../src/domain/usage-alert-spike.ts';
import type { UsageEvent } from '../../src/domain/usage-events.ts';
import { alertSpikes, alertUsage } from '../../src/engine/usage-alerts.ts';
import { startTestApp, tempDbPath, type TestApp } from '../support/app.ts';

const apps: TestApp[] = [];
const cleanups: (() => void)[] = [];

afterEach(async () => {
  for (const a of apps.splice(0)) await a.stop();
  for (const c of cleanups.splice(0)) c();
});

const NOW = Date.parse('2026-12-02T10:00:00.000Z');
const ago = (minutes: number): string => new Date(NOW - minutes * 60_000).toISOString();
const RULE: SpikeAlertRule = {
  id: 'spike-job-tokens', kind: 'spike', per: 'job', on: true, severity: 'info', scope: { kind: 'all' }, metric: 'tokens', windowMinutes: 5, baselineDays: 14,
  multiple: 5, minimum: 2_000, cooldownMinutes: 0, dailyCap: 20,
};
let n = 0;
const event = (jobId: string, at: string, tokens: number): UsageEvent => ({
  id: `e${++n}`, at, jobId, session: 's1', harness: 'claude-code', source: 'log', readAt: at, model: 'claude-opus-5-5', input: tokens, output: 0, cacheRead: 0, cacheWrite: 0,
});

async function boot(): Promise<{ a: TestApp; store: ReturnType<TestApp['user']>['store']; baselineJob: string; job: string }> {
  const db = tempDbPath();
  cleanups.push(db.cleanup);
  const a = await startTestApp({ dbPath: db.dbPath });
  apps.push(a);
  const { store } = a.user();
  expect((await a.ui('/ui/api/usage-alerts/rules', { rules: [RULE] }, { token: await a.login() })).status).toBe(200);
  return { a, store, baselineJob: (await a.pull({ op: 'echo' })).id, job: (await a.pull({ op: 'echo' })).id };
}

describe('the spike rule per job (issue #3023, part 22)', () => {
  it('raises one alert for a job far above the usual minute, and clears it when its rate goes back', async () => {
    const { a, store, baselineJob, job } = await boot();
    // The baseline, two days before: minutes of 1,000 tokens (two calls in one of them, still 1,000), and one of 3,000.
    store.usageEvents.add([event(baselineJob, ago(2 * 1440), 1_000), event(baselineJob, ago(2 * 1440 + 1), 1_000), event(baselineJob, ago(2 * 1440 + 2), 3_000),
      event(baselineJob, ago(2 * 1440 + 3.5), 500), event(baselineJob, ago(2 * 1440 + 3.6), 500)]);
    expect(store.usageEvents.minuteBaseline(ago(20_160), ago(0))).toEqual({ minutes: 4, tokens: 1_000, costUsd: 0 });
    expect(store.usageEvents.minuteBaseline(ago(20_160), ago(0), [])).toEqual({ minutes: 0, tokens: 0, costUsd: 0 });
    // The job: 30,000 tokens in its last 5 minutes, 6,000 a minute.
    store.usageEvents.add([event(job, ago(4), 10_000), event(job, ago(2), 10_000), event(job, ago(0), 10_000)]);
    let at = NOW;
    const c = { store, clock: { now: () => new Date(at) } };
    alertUsage(c, job, () => false);
    alertUsage(c, job, () => false);
    alertSpikes(c);
    const raised = await a.events('types=usage_alert.raised');
    expect(raised).toHaveLength(1);
    expect(raised[0]!.jobId).toBe(job);
    expect(raised[0]!.data).toMatchObject({ rule: 'spike-job-tokens', kind: 'spike', metric: 'tokens', windowMinutes: 5, baselineDays: 14, baseline: 1_000, subject: `job:${job}`, used: 6_000, cap: 5_000, unit: 'tokens' });

    // Later calls at a usual rate: the window that ends at the last call holds 1,000 a minute.
    store.usageEvents.add([event(job, ago(-20), 2_500), event(job, ago(-22), 2_500)]);
    at = NOW + 22 * 60_000;
    alertUsage(c, job, () => false);
    expect((await a.events('types=usage_alert.cleared'))[0]!.data).toMatchObject({ rule: 'spike-job-tokens', subject: `job:${job}`, why: 'under' });
  });
});
