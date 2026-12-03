// The "would have fired" preview of the spike rule per job (issue #3023, part 31) over the real database: the preview
// matches what the live rule does at a checkpoint after each model call, with the usual minute of the job's repository's
// jobs in the days before each window.
import { afterEach, describe, expect, it } from 'vitest';
import type { SpikeAlertRule } from '../../src/domain/usage-alert-spike.ts';
import type { UsageAlert } from '../../src/domain/usage-alerts.ts';
import type { UsageEvent } from '../../src/domain/usage-events.ts';
import { previewUsageAlerts } from '../../src/engine/usage-alert-preview.ts';
import { alertUsage } from '../../src/engine/usage-alerts.ts';
import { startTestApp, tempDbPath, type TestApp } from '../support/app.ts';

const apps: TestApp[] = [];
const cleanups: (() => void)[] = [];

afterEach(async () => {
  for (const a of apps.splice(0)) await a.stop();
  for (const c of cleanups.splice(0)) c();
});

const NOW = Date.parse('2026-12-02T10:00:00.000Z');
const ago = (minutes: number): string => new Date(NOW - minutes * 60_000).toISOString();
let n = 0;
const event = (jobId: string, at: string, tokens: number, costUsd?: number): UsageEvent => ({
  id: `e${++n}`, at, jobId, session: 's1', harness: 'claude-code', source: 'log', readAt: at, model: 'claude-opus-5-5', input: tokens, output: 0, cacheRead: 0, cacheWrite: 0,
  ...(costUsd !== undefined ? { costUsd } : {}),
});
const fields = ({ raisedAt, clearedAt, cleared, subject, jobId, used, cap, text }: Pick<UsageAlert, 'raisedAt' | 'clearedAt' | 'cleared' | 'subject' | 'jobId' | 'used' | 'cap' | 'text'>) =>
  ({ raisedAt, clearedAt, cleared, subject, jobId, used, cap, text });
const sorted = <T extends { raisedAt: string; text: string }>(xs: T[]): T[] => [...xs].sort((x, y) => x.raisedAt.localeCompare(y.raisedAt) || x.text.localeCompare(y.text));

const BASE = { kind: 'spike', per: 'job', on: true, severity: 'info', windowMinutes: 5, baselineDays: 1, multiple: 3, cooldownMinutes: 0, dailyCap: 20 } as const;
const RULES: SpikeAlertRule[] = [
  { ...BASE, id: 'tokens', scope: { kind: 'all' }, metric: 'tokens', minimum: 1_000 },
  { ...BASE, id: 'cost', scope: { kind: 'repo', repo: 'owner/a' }, metric: 'costUsd', minimum: 0.1 },
];

describe('the preview of the spike rule per job (issue #3023, part 31)', () => {
  it('matches the live rule run at a checkpoint after each model call', async () => {
    const db = tempDbPath();
    cleanups.push(db.cleanup);
    const a = await startTestApp({ dbPath: db.dbPath });
    apps.push(a);
    expect((await a.ui('/ui/api/usage-alerts/rules', { rules: RULES }, { token: await a.login() })).status).toBe(200);
    const usual = await a.pull({ op: 'echo' }, { repo: 'owner/a' });
    const other = await a.pull({ op: 'echo' }, { repo: 'owner/b' });
    const one = await a.pull({ op: 'echo' }, { repo: 'owner/a' });
    const { store } = a.user();
    // The baseline: owner/a's usual minutes of about 1,000 tokens and $0.05, two calls in one of them; owner/b's large minute.
    store.usageEvents.add([event(usual.id, ago(600), 1_000, 0.05), event(usual.id, ago(500.5), 600, 0.03), event(usual.id, ago(500.2), 500, 0.02), event(usual.id, ago(400), 900, 0.04)]);
    store.usageEvents.add([event(other.id, ago(300), 90_000, 5)]);
    // Job one: a burst, then a usual rate, against a baseline that comes to hold its own burst.
    const calls: [number, number, number][] = [[50, 8_000, 0.4], [48, 8_000, 0.4], [47.5, 4_000, 0.2], [30, 500, 0.01], [10, 500, 0.01], [9.5, 6_000, 0.3]];
    for (const [minutes, tokens, cost] of calls) {
      store.usageEvents.add([event(one.id, ago(minutes), tokens, cost)]);
      alertUsage({ store, clock: { now: () => new Date(ago(minutes)) } }, one.id, () => false);
    }

    const live = store.usageAlerts.list({ state: 'all', now: ago(0) });
    const p = previewUsageAlerts(store, RULES, { from: ago(60), to: ago(0) });
    for (const [i, rule] of ['tokens', 'cost'].entries()) {
      const own = sorted(live.filter((x) => x.rule === rule).map(fields));
      expect(own.length).toBeGreaterThan(0);
      expect(p.rules[i]).toMatchObject({ rule, previewed: true, raised: own.length });
      expect(sorted(p.rules[i]!.alerts.map(fields))).toEqual(own);
    }
  });
});
