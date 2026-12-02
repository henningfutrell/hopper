// Usage alerts (issue #3023, part 3): the spike rule over the real database. The spike pass sums the usage events of the
// jobs in a rule's scope in the window that ends now and in the same window on each day before; a spike against the seeded
// baseline raises one alert, not one per event or per pass, and clears when the numbers go back. A repository rule counts
// only that repository's jobs. A rule taken away clears its open alert.
import { afterEach, describe, expect, it } from 'vitest';
import type { UsageAlertSettings } from '../../src/domain/usage-alerts.ts';
import type { UsageEvent } from '../../src/domain/usage-events.ts';
import { alertSpikes } from '../../src/engine/usage-alerts.ts';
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
  const a = await startTestApp({ dbPath: db.dbPath, plugins: { executors: [{ name: 'test', plugin: 'test' }] } });
  apps.push(a);
  return a;
}

const SPIKE = { id: 'spike', kind: 'spike', on: true, severity: 'warning', scope: { kind: 'all' }, metric: 'tokens', windowMinutes: 60, baselineDays: 3, multiple: 3, minimum: 1000, cooldownMinutes: 0, dailyCap: 20 };
const NOW = Date.parse('2026-12-02T10:00:00.000Z');
const ago = (minutes: number): string => new Date(NOW - minutes * 60_000).toISOString();
const DAY = 24 * 60;
let n = 0;
const event = (jobId: string, at: string, tokens: number): UsageEvent => ({
  id: `e${++n}`, at, jobId, session: 's1', harness: 'claude-code', source: 'log', readAt: at, model: 'claude-opus-5-5', input: tokens, output: 0, cacheRead: 0, cacheWrite: 0,
});

describe('the spike alerts (issue #3023, part 3)', () => {
  it('raise one alert for a spike against the seeded baseline, and clear it when the numbers go back', async () => {
    const a = await boot();
    const token = await a.login();
    expect((await a.ui('/ui/api/usage-alerts/rules', { rules: [SPIKE] }, { token })).status).toBe(200);
    const job = await a.pull({ op: 'echo' });
    const { store } = a.user();
    // The baseline: 1,000 tokens in the same hour on each of the 3 days before; out of the hour, more, which does not count.
    store.usageEvents.add([1, 2, 3].flatMap((d) => [event(job.id, ago(d * DAY + 30), 1000), event(job.id, ago(d * DAY + 90), 50_000)]));
    // The spike: 4,000 tokens in the last hour, in many events.
    store.usageEvents.add(Array.from({ length: 8 }, (_, i) => event(job.id, ago(5 + i), 500)));
    let at = NOW;
    const c = { store, clock: { now: () => new Date(at) } };

    alertSpikes(c);
    alertSpikes(c);
    const raised = await a.events('types=usage_alert.raised');
    expect(raised).toHaveLength(1);
    expect(raised[0]!.jobId).toBeUndefined();
    expect(raised[0]!.data).toMatchObject({ rule: 'spike', kind: 'spike', metric: 'tokens', windowMinutes: 60, baselineDays: 3, baseline: 1000, subject: 'all', used: 4000, cap: 3000, unit: 'tokens' });

    // An hour on, the last hour holds nothing: the alert clears.
    at = NOW + 61 * 60_000;
    alertSpikes(c);
    expect((await a.events('types=usage_alert.cleared'))[0]!.data).toMatchObject({ rule: 'spike', subject: 'all', why: 'under' });
    expect(store.usageAlerts.open()).toEqual([]);
  });

  it('count only the jobs of a repository rule\'s repository; a rule taken away clears its open alert', async () => {
    const a = await boot();
    const token = await a.login();
    const mine = await a.pull({ op: 'echo' }, { repo: 'owner/a' });
    const other = await a.pull({ op: 'echo' }, { repo: 'owner/b' });
    const { store } = a.user();
    store.usageEvents.add([event(other.id, ago(5), 9000), event(mine.id, ago(5), 900)]);
    const c = { store, clock: { now: () => new Date(NOW) } };
    const rules = (scope: object): UsageAlertSettings => ({ rules: [{ ...SPIKE, scope } as UsageAlertSettings['rules'][number]] });

    expect((await a.ui('/ui/api/usage-alerts/rules', rules({ kind: 'repo', repo: 'owner/a' }), { token })).status).toBe(200);
    alertSpikes(c);
    expect(store.usageAlerts.open()).toEqual([]);

    expect((await a.ui('/ui/api/usage-alerts/rules', rules({ kind: 'repo', repo: 'owner/b' }), { token })).status).toBe(200);
    alertSpikes(c);
    expect(store.usageAlerts.open()).toMatchObject([{ rule: 'spike', subject: 'repo:owner/b', repo: 'owner/b', used: 9000 }]);

    expect((await a.ui('/ui/api/usage-alerts/rules', { rules: [] }, { token })).status).toBe(200);
    alertSpikes(c);
    expect(store.usageAlerts.open()).toEqual([]);
    expect((await a.events('types=usage_alert.cleared'))[0]!.data).toMatchObject({ rule: 'spike', why: 'off' });
  });
});
