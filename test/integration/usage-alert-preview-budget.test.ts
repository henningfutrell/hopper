// The "would have fired" preview of a budget rule (issue #3023, part 32) over the real database: with the caps as they are
// now, the preview matches what the live rule does at a checkpoint after each model call — the job's budget, the UTC day's,
// a repository's day and the month's, across a UTC midnight.
import { afterEach, describe, expect, it } from 'vitest';
import { useCostUsd } from '../../src/domain/priced-parts.ts';
import { SHIPPED_PRICING } from '../../src/domain/price-book.ts';
import type { BudgetAlertRule, UsageAlert } from '../../src/domain/usage-alerts.ts';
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
const MODEL = 'claude-opus-5-5';
let n = 0;
const fields = ({ raisedAt, clearedAt, cleared, subject, jobId, repo, threshold, used, cap, unit, text }: Pick<UsageAlert, 'raisedAt' | 'clearedAt' | 'cleared' | 'subject' | 'jobId' | 'repo' | 'threshold' | 'used' | 'cap' | 'unit' | 'text'>) =>
  ({ raisedAt, clearedAt, cleared, subject, jobId, repo, threshold, used, cap, unit, text });
const sorted = <T extends { raisedAt: string; text: string }>(xs: T[]): T[] => [...xs].sort((x, y) => x.raisedAt.localeCompare(y.raisedAt) || x.text.localeCompare(y.text));

const RULES: BudgetAlertRule[] = [
  { id: 'budget', kind: 'budget', on: true, severity: 'warning', scope: { kind: 'all' }, thresholds: [50, 80, 100], cooldownMinutes: 0, dailyCap: 20 },
  { id: 'repo-a', kind: 'budget', on: true, severity: 'info', scope: { kind: 'repo', repo: 'owner/a' }, thresholds: [50], cooldownMinutes: 0, dailyCap: 20 },
];

describe('the preview of the budget rule (issue #3023, part 32)', () => {
  it('matches the live rule run at a checkpoint after each model call, with the caps as they are now', async () => {
    const db = tempDbPath();
    cleanups.push(db.cleanup);
    const a = await startTestApp({ dbPath: db.dbPath });
    apps.push(a);
    const token = await a.login();
    expect((await a.ui('/ui/api/usage-alerts/rules', { rules: RULES }, { token })).status).toBe(200);
    expect((await a.ui('/ui/api/token-budget', { jobTokens: 3_000, dayTokens: 5_000, repoDayTokens: 3_000, monthTokens: 9_000, dayCostUsd: 0.1 }, { token })).status).toBe(200);
    const one = await a.pull({ op: 'echo' }, { repo: 'owner/a' });
    const two = await a.pull({ op: 'echo' }, { repo: 'owner/b' });
    const { store } = a.user();
    // Calls of the day before (UTC) and of today: each one its own session, so the ledger's day is the call's day.
    const calls: [string, number, number][] = [[one.id, 800, 1_000], [two.id, 760, 1_600], [one.id, 700, 900], [one.id, 500, 1_200], [two.id, 400, 2_000], [one.id, 300, 400], [two.id, 100, 1_500], [one.id, 50, 600]];
    for (const [jobId, minutes, tokens] of calls) {
      const at = ago(minutes), session = `s${++n}`, counts = { input: tokens, output: 0, cacheRead: 0, cacheWrite: 0 };
      const costUsd = useCostUsd(MODEL, counts, SHIPPED_PRICING, at)!;
      const e: UsageEvent = { id: `e${n}`, at, jobId, session, harness: 'claude-code', source: 'log', readAt: at, model: MODEL, ...counts, costUsd };
      store.usageEvents.add([e]);
      store.tokenLedger.put(jobId, session, { models: [{ model: MODEL, turns: 1, ...counts }], first: at, last: at }, { readAt: at });
      alertUsage({ store, clock: { now: () => new Date(at) } }, jobId, () => false);
    }

    const live = store.usageAlerts.list({ state: 'all', now: ago(0) });
    const p = previewUsageAlerts(store, RULES, { from: ago(900), to: ago(0) });
    for (const [i, rule] of ['budget', 'repo-a'].entries()) {
      const own = sorted(live.filter((x) => x.rule === rule).map(fields));
      expect(own.length).toBeGreaterThan(0);
      expect(p.rules[i]).toMatchObject({ rule, previewed: true, raised: own.length });
      expect(sorted(p.rules[i]!.alerts.map(fields))).toEqual(own);
    }
    expect(new Set(live.map((x) => x.subject))).toEqual(new Set([`job:${one.id}`, `job:${two.id}`, 'day', 'repo:owner/a', 'repo:owner/b', 'month']));
  });
});
