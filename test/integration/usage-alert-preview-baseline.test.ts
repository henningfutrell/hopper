// The "would have fired" preview of the rogue prompt checks that read a baseline (issue #3023, part 30) over the real
// database: the preview of a `reasoning`, `size` or `new` rule matches what the live rule does at a checkpoint after each
// model call, with the baseline of the job's repository's jobs, every job's when it has none.
import { afterEach, describe, expect, it } from 'vitest';
import type { UsageAlertPreview } from '../../src/domain/usage-alert-preview.ts';
import type { UsageAlert, UsageAlertRule } from '../../src/domain/usage-alerts.ts';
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

async function boot(): Promise<TestApp> {
  const db = tempDbPath();
  cleanups.push(db.cleanup);
  const a = await startTestApp({ dbPath: db.dbPath, plugins: { executors: [{ name: 'test', plugin: 'test' }] } });
  apps.push(a);
  return a;
}

const NOW = Date.parse('2026-12-02T10:00:00.000Z');
const ago = (minutes: number): string => new Date(NOW - minutes * 60_000).toISOString();
let n = 0;
const event = (jobId: string, at: string, over: Partial<UsageEvent> = {}): UsageEvent => ({
  id: `e${++n}`, at, jobId, session: 's1', harness: 'claude-code', source: 'log', readAt: at, model: 'claude-opus-5-5', input: 100, output: 10, cacheRead: 0, cacheWrite: 0, ...over,
});
const fields = ({ raisedAt, clearedAt, cleared, subject, jobId, used, cap, text }: Pick<UsageAlert, 'raisedAt' | 'clearedAt' | 'cleared' | 'subject' | 'jobId' | 'used' | 'cap' | 'text'>) =>
  ({ raisedAt, clearedAt, cleared, subject, jobId, used, cap, text });
/** By time, then words: alerts raised at one time are in no fixed order in the store. */
const sorted = <T extends { raisedAt: string; text: string }>(xs: T[]): T[] => [...xs].sort((x, y) => x.raisedAt.localeCompare(y.raisedAt) || x.text.localeCompare(y.text));
const previewed = (p: UsageAlertPreview, i: number) => sorted(p.rules[i]!.alerts.map(fields));

const BASE = { kind: 'prompt', on: true, severity: 'info', scope: { kind: 'all' }, windowMinutes: 10, baselineDays: 1, cooldownMinutes: 0, dailyCap: 20 } as const;
const RULES = [
  { ...BASE, id: 'reasoning', check: 'reasoning', limit: 2, minimum: 100 },
  { ...BASE, id: 'size', check: 'size', limit: 4, minimum: 1000 },
  { ...BASE, id: 'new', check: 'new', limit: 2, minimum: 10 },
] as UsageAlertRule[];

describe('the preview of the baseline prompt checks (issue #3023, part 30)', () => {
  it('matches the reasoning, size and new rules run at a checkpoint after each model call', async () => {
    const a = await boot();
    const token = await a.login();
    expect((await a.ui('/ui/api/usage-alerts/rules', { rules: RULES }, { token })).status).toBe(200);
    const usual = await a.pull({ op: 'echo' }, { repo: 'owner/a' });
    const other = await a.pull({ op: 'echo' }, { repo: 'owner/b' });
    const one = await a.pull({ op: 'echo' }, { repo: 'owner/a' });
    const { store } = a.user();
    // The baseline: owner/a's usual job made 20 calls of about 100 tokens, with no reasoning, on claude-code; owner/b ran codex.
    store.usageEvents.add(Array.from({ length: 20 }, (_, i) => event(usual.id, ago(600 - i), { input: 100 + i })));
    store.usageEvents.add([event(other.id, ago(500), { model: 'gpt-5.5', harness: 'codex' })]);
    // Then job one: a large prompt with reasoning, a codex call, and a quiet call that clears them all.
    const calls: [number, Partial<UsageEvent>][] = [[50, { input: 2000, reasoning: 150 }], [45, { model: 'gpt-5.5', harness: 'codex' }], [30, {}]];
    for (const [minutes, over] of calls) {
      store.usageEvents.add([event(one.id, ago(minutes), over)]);
      alertUsage({ store, clock: { now: () => new Date(ago(minutes)) } }, one.id, () => false);
    }

    const live = store.usageAlerts.list({ state: 'all', now: ago(0) });
    const p = previewUsageAlerts(store, RULES, { from: ago(60), to: ago(0) });
    for (const [i, rule] of ['reasoning', 'size', 'new'].entries()) {
      const own = sorted(live.filter((x) => x.rule === rule).map(fields));
      expect(own.length).toBeGreaterThan(0);
      expect(p.rules[i]).toMatchObject({ rule, previewed: true, raised: own.length });
      expect(previewed(p, i)).toEqual(own);
    }
  });
});
