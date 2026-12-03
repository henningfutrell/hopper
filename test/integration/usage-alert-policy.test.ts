// Usage alerts (issue #3023, part 25): the rules in the policy layers, over the real daemon and the fake herdr, as
// usage-alerts.test.ts. The instance admin saves the org layer (rules, allowed actions, overrides); a user's jobs get its
// rules even when the user turned every rule of their own off; only an override turns an org rule off for one user, and
// its open alerts clear. Each change is a `usage_alert.policy_changed` event.
import { homedir } from 'node:os';
import { gzipSync } from 'node:zlib';
import { afterEach, describe, expect, it } from 'vitest';
import { ADMIN_ID, type CheckpointCapture } from '../../src/domain/types.ts';
import type { UsageAlert } from '../../src/domain/usage-alerts.ts';
import type { EffectiveAlertRule, UsageAlertPolicy } from '../../src/domain/usage-alert-policy.ts';
import { createFakeHerdrClient } from '../../src/executors/herdr/index.ts';
import { startTestApp, tempDbPath, type TestApp } from '../support/app.ts';
import { waitFor } from '../support/wait.ts';

const apps: TestApp[] = [];
const cleanups: (() => void)[] = [];
afterEach(async () => {
  for (const a of apps.splice(0)) await a.stop();
  for (const c of cleanups.splice(0)) c();
});

const WORKING = { steps: ['● Sanding'], output: [], end: 'working' as const };
const EXECUTORS = [{ name: 'test', plugin: 'test' }, { name: 'herdr-claude', plugin: 'herdr-claude', options: { pollMs: 10, idleNudgeMs: 5000, promptSteadyMs: 100 } }];
const item = { executor: 'herdr-claude', prompt: 'Paint the shed', env: {} };
// 1,610 tokens.
const LINE = JSON.stringify({ type: 'assistant', timestamp: '2026-10-21T08:00:00.000Z', requestId: 'r-m1', message: { id: 'm1', model: 'claude-opus-5-5', content: [{ type: 'text', text: 'x' }], usage: { input_tokens: 10, output_tokens: 100, cache_read_input_tokens: 1000, cache_creation_input_tokens: 500 } } });
const capture: CheckpointCapture = { taken: { branch: 'hopper/shed', base: 'b'.repeat(40), head: 'c'.repeat(40), commits: [], patch: gzipSync(''), session: gzipSync(`${LINE}\n`) } };

const ORG_BUDGET = { id: 'org-budget', kind: 'budget', on: true, severity: 'critical', scope: { kind: 'all' }, thresholds: [50], cooldownMinutes: 0, dailyCap: 20 } as const;
const ORG_LOOP = { id: 'org-loop', kind: 'runaway', on: true, severity: 'warning', scope: { kind: 'all' }, metric: 'calls', limit: 500, windowMinutes: 10, action: 'notify', cooldownMinutes: 60, dailyCap: 20 } as const;

type PolicyView = { org: UsageAlertPolicy; effective: EffectiveAlertRule[] };
const view = async (a: TestApp): Promise<PolicyView> => (await a.api('GET', '/api/usage-alerts/policy')).body as PolicyView;
const alerts = async (a: TestApp, q = ''): Promise<UsageAlert[]> => ((await a.api('GET', `/api/usage/alerts${q}`)).body as { alerts: UsageAlert[] }).alerts;

async function boot(): Promise<{ a: TestApp; herdr: ReturnType<typeof createFakeHerdrClient> }> {
  const db = tempDbPath();
  cleanups.push(db.cleanup);
  const herdr = createFakeHerdrClient({ session: 'jh-test', turns: [WORKING, WORKING], repositories: [`${homedir()}/shed`], checkpoint: capture });
  const a = await startTestApp({ dbPath: db.dbPath, plugins: { executors: EXECUTORS, machines: [{ name: 'local', plugin: 'local', options: { lanes: 1, workTree: '~/shed' } }] }, seams: { herdr } });
  apps.push(a);
  return { a, herdr };
}

describe('the usage alert policy layers (issue #3023, part 25)', () => {
  it('has no org rule by default: the effective rules are the user\'s own', async () => {
    const { a } = await boot();
    const v = await view(a);
    expect(v.org).toEqual({ rules: [], actions: ['notify', 'park', 'hold'], overrides: [] });
    expect(v.effective.every((e) => e.layer === 'user')).toBe(true);
    expect(v.effective.map((e) => e.rule.id)).toEqual(((await a.api('GET', '/api/usage-alerts/rules')).body as { rules: { id: string }[] }).rules.map((r) => r.id));
  });

  it('saves the org layer, refuses a bad one, and keeps a user rule out of the org ids', async () => {
    const { a } = await boot();
    const token = await a.login();
    const saved = await a.ui<UsageAlertPolicy>('/ui/api/usage-alerts/policy', { rules: [ORG_LOOP], actions: ['notify', 'hold'] }, { token });
    expect(saved.status).toBe(200);
    expect(saved.body).toEqual({ rules: [ORG_LOOP], actions: ['notify', 'hold'], overrides: [] });
    expect((await a.events('types=usage_alert.policy_changed'))[0]!.data).toMatchObject({ change: 'rules', from: { rules: [], overrides: [] }, to: { rules: [ORG_LOOP], actions: ['notify', 'hold'] } });
    expect((await view(a)).effective[0]).toEqual({ layer: 'org', rule: ORG_LOOP });
    // An org rule's id starts with org-; its action must be allowed; notify always is.
    expect((await a.ui('/ui/api/usage-alerts/policy', { rules: [{ ...ORG_LOOP, id: 'loop' }], actions: ['notify'] }, { token })).status).toBe(400);
    expect((await a.ui('/ui/api/usage-alerts/policy', { rules: [{ ...ORG_LOOP, action: 'park' }], actions: ['notify', 'hold'] }, { token })).status).toBe(400);
    expect((await a.ui('/ui/api/usage-alerts/policy', { rules: [], actions: ['hold'] }, { token })).status).toBe(400);
    // A user rule may not take an org id.
    expect((await a.ui('/ui/api/usage-alerts/rules', { rules: [{ ...ORG_LOOP, id: 'org-mine' }] }, { token })).status).toBe(400);
  });

  it('raises an org rule\'s alert for a user who turned every rule of their own off, until an override turns it off', async () => {
    const { a, herdr } = await boot();
    const token = await a.login();
    expect((await a.ui('/ui/api/usage-alerts/rules', { rules: [] }, { token })).status).toBe(200);
    expect((await a.ui('/ui/api/usage-alerts/policy', { rules: [ORG_BUDGET], actions: ['notify', 'park', 'hold'] }, { token })).status).toBe(200);
    await a.ui('/ui/api/token-budget', { jobTokens: 3000 }, { token });
    const job = await a.pull({}, item);
    await a.waitForStatus(job.id, 'running');
    await waitFor(() => herdr.prompts.length > 0, { what: 'the prompt sent' });

    // 1,610 of 3,000 tokens: the org rule's 50% alert.
    await a.user().engine.checkpoints.take(job.id);
    const [open] = await alerts(a);
    expect(open).toMatchObject({ rule: 'org-budget', severity: 'critical', threshold: 50, used: 1610, jobId: job.id });

    // An override needs a reason, an expiry in the future and a rule the org has.
    const soon = new Date(Date.now() + 3_600_000).toISOString(), past = new Date(Date.now() - 60_000).toISOString();
    const grant = (body: object) => a.ui<UsageAlertPolicy>('/ui/api/usage-alerts/policy/overrides', body, { token });
    expect((await grant({ name: 'calm', rule: 'org-budget', user: ADMIN_ID, reason: 'a load test', expires: past })).status).toBe(400);
    expect((await grant({ name: 'calm', rule: 'org-gone', user: ADMIN_ID, reason: 'a load test', expires: soon })).status).toBe(400);
    const granted = await grant({ name: 'calm', rule: 'org-budget', user: ADMIN_ID, reason: 'a load test', expires: soon });
    expect(granted.status).toBe(200);
    expect(granted.body.overrides).toEqual([expect.objectContaining({ name: 'calm', rule: 'org-budget', user: ADMIN_ID, reason: 'a load test', expires: soon })]);
    expect((await view(a)).effective[0]).toEqual({ layer: 'org', rule: { ...ORG_BUDGET, on: false }, override: 'calm' });

    // The next checkpoint: the org rule is off for this user, and its alert clears.
    await a.user().engine.checkpoints.take(job.id);
    expect(await alerts(a)).toEqual([]);
    expect((await a.events('types=usage_alert.cleared'))[0]!.data).toMatchObject({ alertId: open!.id, why: 'off' });

    // Removed: the rule applies again; a name not granted is a 404.
    expect((await a.ui('/ui/api/usage-alerts/policy/overrides/remove', { name: 'nope' }, { token })).status).toBe(404);
    const removed = await a.ui<UsageAlertPolicy>('/ui/api/usage-alerts/policy/overrides/remove', { name: 'calm' }, { token });
    expect(removed.status).toBe(200);
    expect(removed.body.overrides).toEqual([]);
    await a.user().engine.checkpoints.take(job.id);
    expect((await alerts(a)).map((x) => x.rule)).toEqual(['org-budget']);
    expect((await a.events('types=usage_alert.policy_changed')).map((e) => (e.data as { change: string }).change).sort()).toEqual(['override_granted', 'override_removed', 'rules']);
  });
});
