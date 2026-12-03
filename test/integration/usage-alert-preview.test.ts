// The "would have fired" preview (issue #3023, part 5) over the real database: the preview of a rule matches what the
// live rule does on the same events — the spike pass run at each whole minute, the runaway rule at a checkpoint after
// each model call, the rogue prompt rules (part 12) likewise. POST /ui/api/usage-alerts/preview checks the rules as a save does, and keeps, raises and sends nothing.
import { afterEach, describe, expect, it } from 'vitest';
import { DEFAULT_MODEL_ROUTING } from '../../src/domain/model-routing.ts';
import type { UsageAlertPreview } from '../../src/domain/usage-alert-preview.ts';
import type { UsageAlert, UsageAlertRule } from '../../src/domain/usage-alerts.ts';
import type { UsageEvent } from '../../src/domain/usage-events.ts';
import { previewUsageAlerts } from '../../src/engine/usage-alert-preview.ts';
import { alertSpikes, alertUsage } from '../../src/engine/usage-alerts.ts';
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

const SPIKE = { id: 'spike', kind: 'spike', on: true, severity: 'warning', scope: { kind: 'all' }, metric: 'tokens', windowMinutes: 30, baselineDays: 2, multiple: 3, minimum: 1000, cooldownMinutes: 20, dailyCap: 20 } as UsageAlertRule;
const RUNAWAY = { id: 'loop', kind: 'runaway', on: true, severity: 'critical', scope: { kind: 'all' }, metric: 'calls', limit: 3, windowMinutes: 10, action: 'notify', cooldownMinutes: 0, dailyCap: 20 } as UsageAlertRule;
const NOW = Date.parse('2026-12-02T10:00:00.000Z');
const ago = (minutes: number): string => new Date(NOW - minutes * 60_000).toISOString();
const DAY = 24 * 60;
let n = 0;
const event = (jobId: string, at: string, tokens: number): UsageEvent => ({
  id: `e${++n}`, at, jobId, session: 's1', harness: 'claude-code', source: 'log', readAt: at, model: 'claude-opus-5-5', input: tokens, output: 0, cacheRead: 0, cacheWrite: 0,
});
/** What the live rule kept, as the preview lists it: newest first. */
const kept = (alerts: UsageAlert[]) => alerts.map(({ raisedAt, clearedAt, cleared, subject, jobId, used, cap }) => ({ raisedAt, clearedAt, cleared, subject, jobId, used, cap }));
const previewed = (p: UsageAlertPreview, i = 0) => p.rules[i]!.alerts.map(({ raisedAt, clearedAt, cleared, subject, jobId, used, cap }) => ({ raisedAt, clearedAt, cleared, subject, jobId, used, cap }));

describe('the "would have fired" preview (issue #3023, part 5)', () => {
  it('matches the spike pass run at each whole minute over the same events', async () => {
    const a = await boot();
    const token = await a.login();
    expect((await a.ui('/ui/api/usage-alerts/rules', { rules: [SPIKE] }, { token })).status).toBe(200);
    const job = await a.pull({ op: 'echo' });
    const { store } = a.user();
    // A baseline on the 2 days before; then bursts, one under the multiple, two close enough that the cool-down holds one back.
    store.usageEvents.add([1, 2].flatMap((d) => [event(job.id, ago(d * DAY + 100), 600), event(job.id, ago(d * DAY + 30), 400)]));
    store.usageEvents.add([event(job.id, ago(170), 1500), event(job.id, ago(100), 2500), event(job.id, ago(95), 1000), event(job.id, ago(60), 3000), event(job.id, ago(25), 5000)]);
    let at = NOW - 180 * 60_000;
    const c = { store, clock: { now: () => new Date(at) } };
    for (at += 60_000; at <= NOW; at += 60_000) alertSpikes(c);

    const live = kept(store.usageAlerts.list({ state: 'all', now: ago(0) }));
    expect(live.length).toBeGreaterThan(1);
    const p = previewUsageAlerts(store, [SPIKE], { from: ago(180), to: ago(0) });
    expect(p.rules[0]).toMatchObject({ rule: 'spike', previewed: true, raised: live.length });
    expect(previewed(p)).toEqual(live);
  });

  it('matches the runaway rule run at a checkpoint after each model call', async () => {
    const a = await boot();
    const token = await a.login();
    expect((await a.ui('/ui/api/usage-alerts/rules', { rules: [RUNAWAY] }, { token })).status).toBe(200);
    const one = await a.pull({ op: 'echo' }, { repo: 'owner/a' });
    const two = await a.pull({ op: 'echo' }, { repo: 'owner/b' });
    const { store } = a.user();
    const calls = [[one.id, 50], [two.id, 49], [one.id, 48], [one.id, 47], [two.id, 46], [one.id, 30], [one.id, 29], [one.id, 28], [one.id, 27], [one.id, 5]] as const;
    for (const [jobId, minutes] of calls) {
      store.usageEvents.add([event(jobId, ago(minutes), 10)]);
      alertUsage({ store, clock: { now: () => new Date(ago(minutes)) } }, jobId, () => false);
    }

    const live = kept(store.usageAlerts.list({ state: 'all', now: ago(0) }));
    expect(live.length).toBe(2);
    const p = previewUsageAlerts(store, [RUNAWAY], { from: ago(60), to: ago(0) });
    expect(p.rules[0]).toMatchObject({ rule: 'loop', previewed: true, raised: 2 });
    expect(previewed(p)).toEqual(live);
  });

  it('matches the rule of calls with no push run at a checkpoint after each model call and push (part 21)', async () => {
    const a = await boot();
    const rule = { ...RUNAWAY, metric: 'noPush' } as UsageAlertRule;
    const token = await a.login();
    expect((await a.ui('/ui/api/usage-alerts/rules', { rules: [rule] }, { token })).status).toBe(200);
    const job = await a.pull({ op: 'echo' });
    const { store } = a.user();
    const push = (minutes: number): void => {
      store.events.append({ type: 'github_proxy.done', jobId: job.id, at: ago(minutes), data: { requestId: `p${minutes}`, op: 'git.push', repo: 'owner/a', refs: ['refs/heads/x'], heads: ['c'.repeat(40)] } });
    };
    // Three calls, a push, one call (clears), then three calls with no push again.
    for (const step of [50, 49, 48, 'push', 46, 45, 44, 43] as const) {
      if (step === 'push') { push(47); continue; }
      store.usageEvents.add([event(job.id, ago(step), 10)]);
      alertUsage({ store, clock: { now: () => new Date(ago(step)) } }, job.id, () => false);
    }

    const live = kept(store.usageAlerts.list({ state: 'all', now: ago(0) }));
    expect(live.map((l) => [l.raisedAt, l.clearedAt])).toEqual([[ago(44), undefined], [ago(48), ago(46)]]);
    const p = previewUsageAlerts(store, [rule], { from: ago(60), to: ago(0) });
    expect(p.rules[0]).toMatchObject({ rule: 'loop', previewed: true, raised: 2 });
    expect(previewed(p)).toEqual(live);
  });

  it('matches the rogue prompt rules run at a checkpoint after each model call (part 12)', async () => {
    const a = await boot();
    const token = await a.login();
    const bloat = { id: 'bloat', kind: 'prompt', on: true, severity: 'warning', scope: { kind: 'all' }, check: 'bloat', windowMinutes: 10, limit: 10, minimum: 1000, cooldownMinutes: 0, dailyCap: 20 } as UsageAlertRule;
    const growth = { ...bloat, id: 'growth', check: 'growth', limit: 3, minimum: 0 } as UsageAlertRule;
    expect((await a.ui('/ui/api/usage-alerts/rules', { rules: [bloat, growth] }, { token })).status).toBe(200);
    const one = await a.pull({ op: 'echo' }, { repo: 'owner/a' });
    const two = await a.pull({ op: 'echo' }, { repo: 'owner/b' });
    const { store } = a.user();
    // Job one sends bloated prompts, then calls that answer as much as they read; job two's context grows at each call.
    const calls = [[one.id, 50, 2000, 100], [two.id, 49, 10, 10], [two.id, 48, 20, 10], [two.id, 47, 30, 10], [one.id, 30, 100, 100], [two.id, 20, 5, 10]] as const;
    for (const [jobId, minutes, input, output] of calls) {
      store.usageEvents.add([{ ...event(jobId, ago(minutes), input), output }]);
      alertUsage({ store, clock: { now: () => new Date(ago(minutes)) } }, jobId, () => false);
    }

    const live = store.usageAlerts.list({ state: 'all', now: ago(0) });
    const p = previewUsageAlerts(store, [bloat, growth], { from: ago(60), to: ago(0) });
    for (const [i, rule] of ['bloat', 'growth'].entries()) {
      const own = kept(live.filter((x) => x.rule === rule));
      expect(own.length).toBe(1);
      expect(p.rules[i]).toMatchObject({ rule, previewed: true, raised: 1 });
      expect(previewed(p, i)).toEqual(own);
    }
  });

  it('matches the drift rules run at a checkpoint after each model call, with the routing policy as it is now (part 28)', async () => {
    const a = await boot();
    const token = await a.login();
    const policy = { id: 'policy', kind: 'drift', on: true, severity: 'warning', scope: { kind: 'all' }, check: 'policy', windowMinutes: 10, cooldownMinutes: 0, dailyCap: 20 } as UsageAlertRule;
    const unpriced = { ...policy, id: 'unpriced', check: 'unpriced' } as UsageAlertRule;
    const served = { ...policy, id: 'served', check: 'served' } as UsageAlertRule;
    expect((await a.ui('/ui/api/usage-alerts/rules', { rules: [policy, unpriced, served] }, { token })).status).toBe(200);
    expect((await a.ui('/ui/api/routing-policy/user', { rules: [{ name: 'sonnet-only', layer: 'user', guard: { models: ['sonnet', 'claude-sonnet-*'] } }] }, { token })).status).toBe(200);
    const one = await a.pull({ op: 'echo' }, { repo: 'owner/a' });
    const two = await a.pull({ op: 'echo' }, { repo: 'owner/b' });
    const { store } = a.user();
    const calls = [[one.id, 50, 'claude-sonnet-5-5', 'sonnet'], [one.id, 49, 'claude-opus-5-5', 'sonnet'], [two.id, 48, 'claude-mystery-9', undefined], [one.id, 30, 'claude-sonnet-5-5', undefined], [two.id, 20, 'claude-sonnet-5-5', undefined]] as const;
    for (const [jobId, minutes, model, requestedModel] of calls) {
      store.usageEvents.add([{ ...event(jobId, ago(minutes), 10), model, ...(requestedModel ? { requestedModel } : {}) }]);
      alertUsage({ store, clock: { now: () => new Date(ago(minutes)) } }, jobId, () => false);
    }

    const live = store.usageAlerts.list({ state: 'all', now: ago(0) });
    const p = previewUsageAlerts(store, [policy, unpriced, served], { from: ago(60), to: ago(0) });
    for (const [i, rule] of ['policy', 'unpriced', 'served'].entries()) {
      const own = kept(live.filter((x) => x.rule === rule));
      expect(own.length).toBeGreaterThan(0);
      expect(p.rules[i]).toMatchObject({ rule, kind: 'drift', previewed: true, raised: own.length });
      expect(previewed(p, i)).toEqual(own);
    }
  });

  it('matches the tier rule run at a checkpoint after each model call, with each job\'s model route (part 29)', async () => {
    const db = tempDbPath();
    cleanups.push(db.cleanup);
    const a = await startTestApp({ dbPath: db.dbPath });
    apps.push(a);
    const tier = { id: 'tier', kind: 'prompt', on: true, severity: 'info', scope: { kind: 'all' }, check: 'tier', windowMinutes: 10, limit: 1.5, minimum: 10, cooldownMinutes: 0, dailyCap: 20 } as UsageAlertRule;
    const { store } = a.user();
    store.settings.setUsageAlerts({ rules: [tier] });
    store.settings.setModelRouting({ ...DEFAULT_MODEL_ROUTING, on: true, executors: ['scripted'], strong: { model: 'opus', jobTokens: 0, jobCostUsd: 0 } });
    const cheap = await a.pull({ op: 'echo' }, { title: 'Fix a typo', body: 'One word is wrong.', repo: 'owner/a' });
    expect(cheap.spec.modelRoute).toMatchObject({ choice: 'cheap', model: 'sonnet' });
    const long = Array.from({ length: 12 }, (_, i) => `- [ ] step ${i}: change the module and its tests`).join('\n');
    const other = await a.pull({ op: 'echo' }, { title: 'Split the store', body: long, repo: 'owner/b' });
    expect(other.spec.modelRoute).toMatchObject({ choice: 'strong' });
    // The cheap job runs opus twice, each time beside a sonnet call that gives the tier its price; the strong job's opus raises nothing.
    const calls = [[cheap.id, 50, 'claude-sonnet-5-5'], [cheap.id, 49, 'claude-opus-5-5'], [other.id, 48, 'claude-opus-5-5'], [cheap.id, 30, 'claude-sonnet-5-5'], [cheap.id, 21, 'claude-sonnet-5-5'], [cheap.id, 20, 'claude-opus-5-5']] as const;
    for (const [jobId, minutes, model] of calls) {
      store.usageEvents.add([{ ...event(jobId, ago(minutes), 10), model }]);
      alertUsage({ store, clock: { now: () => new Date(ago(minutes)) } }, jobId, () => false);
    }

    const live = kept(store.usageAlerts.list({ state: 'all', now: ago(0) }));
    expect(live.length).toBe(2);
    const p = previewUsageAlerts(store, [tier], { from: ago(60), to: ago(0) });
    expect(p.rules[0]).toMatchObject({ rule: 'tier', kind: 'prompt', previewed: true, raised: 2 });
    expect(previewed(p)).toEqual(live);
  });

  it('previews a drift rule at POST /ui/api/usage-alerts/preview with the org\'s routing policy (part 28)', async () => {
    const a = await boot();
    const token = await a.login();
    expect((await a.ui('/ui/api/routing-policy/org', { rules: [{ name: 'sonnet-only', layer: 'org', guard: { models: ['sonnet', 'claude-sonnet-*'] } }] }, { token })).status).toBe(200);
    const job = await a.pull({ op: 'echo' });
    const { store } = a.user();
    store.usageEvents.add([{ ...event(job.id, new Date(Date.now() - 10 * 60_000).toISOString(), 10), model: 'claude-opus-5-5' }]);
    const policy = { id: 'policy', kind: 'drift', on: true, severity: 'warning', scope: { kind: 'all' }, check: 'policy', windowMinutes: 60, cooldownMinutes: 0, dailyCap: 20 };
    const r = await a.ui('/ui/api/usage-alerts/preview', { rules: [policy], days: 1 }, { token });
    expect(r.status).toBe(200);
    expect((r.body as UsageAlertPreview).rules[0]).toMatchObject({ rule: 'policy', previewed: true, raised: 1 });
    expect((r.body as UsageAlertPreview).rules[0]!.alerts[0]).toMatchObject({ jobId: job.id, text: 'The job ran model claude-opus-5-5, which its routing policy does not allow: 1 model call in 60 minutes.' });
    expect(store.usageAlerts.list({ state: 'all', now: new Date().toISOString() })).toEqual([]);
  });

  it('answers at POST /ui/api/usage-alerts/preview, checks the rules, and keeps, raises and sends nothing', async () => {
    const a = await boot();
    const token = await a.login();
    const job = await a.pull({ op: 'echo' });
    const { store } = a.user();
    store.usageEvents.add(Array.from({ length: 4 }, (_, i) => event(job.id, new Date(Date.now() - (10 + i) * 60_000).toISOString(), 10)));
    const budget = { id: 'budget', kind: 'budget', on: true, severity: 'warning', scope: { kind: 'all' }, thresholds: [50], cooldownMinutes: 60, dailyCap: 20 };
    const r = await a.ui('/ui/api/usage-alerts/preview', { rules: [RUNAWAY, budget], days: 1 }, { token });
    expect(r.status).toBe(200);
    const p = r.body as UsageAlertPreview;
    expect(Date.parse(p.to) - Date.parse(p.from)).toBe(DAY * 60_000);
    expect(p).toMatchObject({ truncated: false, rules: [{ rule: 'loop', previewed: true, raised: 1 }, { rule: 'budget', previewed: false, raised: 0 }] });
    expect(p.rules[0]!.alerts[0]).toMatchObject({ jobId: job.id, used: 3, unit: 'calls' });
    expect(store.usageAlerts.list({ state: 'all', now: new Date().toISOString() })).toEqual([]);
    expect(await a.events('types=usage_alert.raised')).toEqual([]);

    expect((await a.ui('/ui/api/usage-alerts/preview', { rules: [RUNAWAY, RUNAWAY] }, { token })).status).toBe(400);
    expect((await a.ui('/ui/api/usage-alerts/preview', { rules: [], days: 31 }, { token })).status).toBe(400);
  });
});
