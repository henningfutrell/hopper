// Usage alerts (issue #3023, part 1): the budget alert rule over the real daemon and the fake herdr, as token-budget.test.ts.
// A checkpoint that keeps a running job's token use raises one alert at each share of its budget it reaches — an event, and
// a row GET /api/usage/alerts lists —, before the budget pause fires; the same numbers again raise nothing new. A person
// acknowledges or snoozes an alert; an admin replaces the rules. The budget pause behaves as before.
import { homedir } from 'node:os';
import { gzipSync } from 'node:zlib';
import { afterEach, describe, expect, it } from 'vitest';
import type { CheckpointCapture } from '../../src/domain/types.ts';
import type { UsageAlert, UsageAlertSettings } from '../../src/domain/usage-alerts.ts';
import { createFakeHerdrClient, type FakeHerdrClient } from '../../src/executors/herdr/index.ts';
import { alertQuietEnded } from '../../src/engine/usage-alerts.ts';
import { startTestApp, tempDbPath, type TestApp } from '../support/app.ts';
import { waitFor } from '../support/wait.ts';

const apps: TestApp[] = [];
const cleanups: (() => void)[] = [];

const WORKING = { steps: ['● Sanding'], output: [], end: 'working' as const };
const EXECUTORS = [{ name: 'test', plugin: 'test' }, { name: 'herdr-claude', plugin: 'herdr-claude', options: { pollMs: 10, idleNudgeMs: 5000, promptSteadyMs: 100 } }];
const item = { executor: 'herdr-claude', prompt: 'Paint the shed', env: {} };

const assistant = (id: string, usage: object): string =>
  JSON.stringify({ type: 'assistant', timestamp: '2026-10-21T08:00:00.000Z', requestId: `r-${id}`, message: { id, model: 'claude-opus-5-5', content: [{ type: 'text', text: 'x' }], usage } });
const capture = (lines: string[]): CheckpointCapture => ({
  taken: { branch: 'hopper/shed', base: 'b'.repeat(40), head: 'c'.repeat(40), commits: [], patch: gzipSync(''), session: gzipSync(`${lines.join('\n')}\n`) },
});
// 1,610 tokens, then 3,665 in all.
const ONE = [assistant('m1', { input_tokens: 10, output_tokens: 100, cache_read_input_tokens: 1000, cache_creation_input_tokens: 500 })];
const TWO = [...ONE, assistant('m2', { input_tokens: 5, output_tokens: 50, cache_read_input_tokens: 2000, cache_creation_input_tokens: 0 })];

async function boot(herdr: FakeHerdrClient): Promise<TestApp> {
  const db = tempDbPath();
  cleanups.push(db.cleanup);
  const a = await startTestApp({ dbPath: db.dbPath, plugins: { executors: EXECUTORS, machines: [{ name: 'local', plugin: 'local', options: { lanes: 1, workTree: '~/shed' } }] }, seams: { herdr } });
  apps.push(a);
  return a;
}

afterEach(async () => {
  for (const a of apps.splice(0)) await a.stop();
  for (const c of cleanups.splice(0)) c();
});

// A job that loops on one tool call: model call after model call, each the same tool use.
const loop = (n: number): string[] => Array.from({ length: n }, (_, i) => JSON.stringify({
  type: 'assistant', timestamp: `2026-10-21T08:0${i}:00.000Z`, requestId: `r-loop-${i}`,
  message: { id: `loop-${i}`, model: 'claude-opus-5-5', content: [{ type: 'tool_use', id: `t-${i}`, name: 'Bash', input: { command: 'ls' } }], usage: { input_tokens: 10, output_tokens: 10 } },
}));
const RUNAWAY = { id: 'loop', kind: 'runaway', on: true, severity: 'critical', scope: { kind: 'all' }, metric: 'calls', limit: 3, windowMinutes: 10, action: 'notify', cooldownMinutes: 60, dailyCap: 20 };

const alerts = async (a: TestApp, q = ''): Promise<UsageAlert[]> => ((await a.api('GET', `/api/usage/alerts${q}`)).body as { alerts: UsageAlert[] }).alerts;

describe('the usage alert rules (issue #3023)', () => {
  it('are the default until an admin replaces them; the change is an event; a bad rule is refused', async () => {
    const a = await boot(createFakeHerdrClient({ session: 'jh-test', turns: [] }));
    const token = await a.login();
    const view = (await a.api('GET', '/api/usage-alerts/rules')).body as UsageAlertSettings;
    expect(view.rules.map((r) => r.id)).toEqual(['budget', 'runaway-calls', 'runaway-cost', 'runaway-repeats', 'runaway-no-push', 'spike-tokens', 'spike-cost', 'drift-policy', 'drift-unpriced', 'drift-served', 'prompt-bloat', 'prompt-growth', 'prompt-reasoning', 'prompt-size', 'prompt-new', 'prompt-tier', 'reconcile-cost', 'spike-job-tokens', 'prompt-repeat', 'runaway-cache-writes', 'content-secret', 'content-override', 'content-url']);
    const to = { rules: [{ ...view.rules[0]!, thresholds: [90] }] };
    const r = await a.ui<UsageAlertSettings>('/ui/api/usage-alerts/rules', to, { token });
    expect(r.status).toBe(200);
    expect(r.body).toEqual(to);
    expect((await a.api('GET', '/api/usage-alerts/rules')).body).toEqual(to);
    expect((await a.events('types=usage_alert.rules_changed'))[0]!.data).toMatchObject({ from: view, to });
    expect((await a.ui('/ui/api/usage-alerts/rules', { rules: [{ ...view.rules[0]!, thresholds: [] }] }, { token })).status).toBe(400);
    expect((await a.ui('/ui/api/usage-alerts/rules', { rules: [{ ...view.rules[0]!, kind: 'nope' }] }, { token })).status).toBe(400);
    expect((await a.ui('/ui/api/usage-alerts/rules', { rules: [{ ...RUNAWAY, limit: 0 }] }, { token })).status).toBe(400);
    expect((await a.ui('/ui/api/usage-alerts/rules', { rules: [{ ...RUNAWAY, action: 'kill' }] }, { token })).status).toBe(400);
  });
});

describe('the budget alerts (issue #3023)', () => {
  it('raise once at each share of a job\'s budget it reaches, before the pause; a person acknowledges or snoozes one', async () => {
    const machine: { checkpoint: CheckpointCapture } = { checkpoint: capture(ONE) };
    const herdr = createFakeHerdrClient(Object.assign(machine, { session: 'jh-test', turns: [WORKING, WORKING], repositories: [`${homedir()}/shed`] }));
    const a = await boot(herdr);
    const token = await a.login();
    await a.ui('/ui/api/token-budget', { jobTokens: 3000 }, { token });
    const job = await a.pull({}, item);
    await a.waitForStatus(job.id, 'running');
    await waitFor(() => herdr.prompts.length > 0, { what: 'the prompt sent' });

    // 1,610 of 3,000 tokens: the 50% alert, once, however many checkpoints read the same numbers.
    await a.user().engine.checkpoints.take(job.id);
    await a.user().engine.checkpoints.take(job.id);
    const raised = await a.events('types=usage_alert.raised');
    expect(raised).toHaveLength(1);
    expect(raised[0]!.jobId).toBe(job.id);
    expect(raised[0]!.data).toMatchObject({ rule: 'budget', budget: 'jobTokens', threshold: 50, used: 1610, cap: 3000, unit: 'tokens' });
    const [fifty] = await alerts(a);
    expect(fifty).toMatchObject({ id: (raised[0]!.data as { alertId: string }).alertId, jobId: job.id, threshold: 50, text: 'The job reached 50% of its token budget: 1,610 of 3,000 tokens.' });
    expect((await a.job(job.id)).status).toBe('running');

    // A person acknowledges it: it stays open, marked.
    const ack = await a.ui<UsageAlert>(`/ui/api/usage-alerts/${fifty!.id}`, { action: 'acknowledge' }, { token });
    expect(ack.status).toBe(200);
    expect(ack.body.acknowledgedAt).toBeDefined();
    expect((await a.events('types=usage_alert.acknowledged'))[0]!.data).toMatchObject({ alertId: fifty!.id });

    // 3,665 tokens: the 100% alert takes the 50% one's place, and the pause fires as before.
    machine.checkpoint = capture(TWO);
    await a.user().engine.checkpoints.take(job.id);
    const parked = await a.waitForStatus(job.id, 'parked', 5000);
    expect(parked.budgetPaused).toMatchObject({ tokens: 3665 });
    expect((await a.events('types=usage_alert.raised')).map((e) => (e.data as { threshold: number }).threshold)).toEqual([50, 100]);
    expect((await a.events('types=usage_alert.cleared'))[0]!.data).toMatchObject({ alertId: fifty!.id, why: 'superseded' });
    const open = await alerts(a);
    expect(open.map((x) => x.threshold)).toEqual([100]);
    expect((await alerts(a, '?state=all')).map((x) => x.threshold).sort()).toEqual([100, 50]);
    expect(await alerts(a, `?job=${job.id}&rule=other`)).toEqual([]);

    // Snoozed: out of the open list until the time passes.
    const snooze = await a.ui<UsageAlert>(`/ui/api/usage-alerts/${open[0]!.id}`, { action: 'snooze', minutes: 60 }, { token });
    expect(snooze.status).toBe(200);
    expect(snooze.body.snoozedUntil).toBeDefined();
    expect(await alerts(a)).toEqual([]);
    expect((await alerts(a, '?state=snoozed')).map((x) => x.id)).toEqual([open[0]!.id]);
    expect((await a.ui('/ui/api/usage-alerts/nope', { action: 'acknowledge' }, { token })).status).toBe(404);
  });

  it('raise nothing while no budget is on', async () => {
    const herdr = createFakeHerdrClient({ session: 'jh-test', turns: [WORKING], repositories: [`${homedir()}/shed`], checkpoint: capture(TWO) });
    const a = await boot(herdr);
    const job = await a.pull({}, item);
    await a.waitForStatus(job.id, 'running');
    await waitFor(() => herdr.prompts.length > 0, { what: 'the prompt sent' });
    await a.user().engine.checkpoints.take(job.id);
    expect(await a.events('types=usage_alert.raised')).toEqual([]);
    expect(await alerts(a, '?state=all')).toEqual([]);
  });
});

describe('the month budget alerts (issue #3023, part 10)', () => {
  it('raise once at each share of the month\'s budget, by UTC month, and clear when the cap is turned off', async () => {
    // Model calls of this month: the month's spend counts them.
    const now = new Date().toISOString();
    const lines = ONE.map((l) => l.replace('2026-10-21T08:00:00.000Z', now));
    const herdr = createFakeHerdrClient({ session: 'jh-test', turns: [WORKING, WORKING], repositories: [`${homedir()}/shed`], checkpoint: capture(lines) });
    const a = await boot(herdr);
    const token = await a.login();
    await a.ui('/ui/api/token-budget', { monthTokens: 3000 }, { token });
    const job = await a.pull({}, item);
    await a.waitForStatus(job.id, 'running');
    await waitFor(() => herdr.prompts.length > 0, { what: 'the prompt sent' });

    await a.user().engine.checkpoints.take(job.id);
    await a.user().engine.checkpoints.take(job.id);
    const raised = await a.events('types=usage_alert.raised');
    expect(raised).toHaveLength(1);
    expect(raised[0]!.jobId).toBeUndefined();
    expect(raised[0]!.data).toMatchObject({ rule: 'budget', budget: 'monthTokens', subject: 'month', period: now.slice(0, 7), threshold: 50, used: 1610, cap: 3000 });
    expect((await alerts(a))[0]!.text).toBe(`The jobs reached 50% of the month's token budget in ${now.slice(0, 7)} (UTC): 1,610 of 3,000 tokens.`);
    expect((await a.job(job.id)).status).toBe('running');

    // The cap turned off: the open month alert clears at the next checkpoint.
    await a.ui('/ui/api/token-budget', { monthTokens: 0 }, { token });
    await a.user().engine.checkpoints.take(job.id);
    expect((await a.events('types=usage_alert.cleared'))[0]!.data).toMatchObject({ rule: 'budget', subject: 'month', why: 'under' });
    expect(await alerts(a)).toEqual([]);
  });

  it('raise once at each share of the job\'s project\'s month budget, and clear when the cap is turned off (issue #3022 part 14)', async () => {
    const now = new Date().toISOString();
    const lines = ONE.map((l) => l.replace('2026-10-21T08:00:00.000Z', now));
    const herdr = createFakeHerdrClient({ session: 'jh-test', turns: [WORKING, WORKING], repositories: [`${homedir()}/shed`], checkpoint: capture(lines) });
    const a = await boot(herdr);
    const token = await a.login();
    a.user().store.settings.setUsageAttribution({ projects: [{ name: 'shed', repos: ['owner/shed'] }], labels: true });
    await a.ui('/ui/api/token-budget', { projectMonthTokens: 2000 }, { token });
    const job = await a.pull({}, { ...item, repo: 'owner/shed' });
    await a.waitForStatus(job.id, 'running');
    await waitFor(() => herdr.prompts.length > 0, { what: 'the prompt sent' });

    await a.user().engine.checkpoints.take(job.id);
    await a.user().engine.checkpoints.take(job.id);
    const raised = await a.events('types=usage_alert.raised');
    expect(raised).toHaveLength(1);
    expect(raised[0]!.data).toMatchObject({ rule: 'budget', budget: 'projectMonthTokens', subject: 'project:shed', period: now.slice(0, 7), threshold: 80, used: 1610, cap: 2000 });
    expect((await alerts(a))[0]!.text).toBe(`The jobs of the project shed reached 80% of its month's token budget in ${now.slice(0, 7)} (UTC): 1,610 of 2,000 tokens.`);

    await a.ui('/ui/api/token-budget', { projectMonthTokens: 0 }, { token });
    await a.user().engine.checkpoints.take(job.id);
    expect((await a.events('types=usage_alert.cleared'))[0]!.data).toMatchObject({ rule: 'budget', subject: 'project:shed', why: 'under' });
    expect(await alerts(a)).toEqual([]);
  });
});

describe('the runaway job alerts (issue #3023, part 2)', () => {
  async function looping(action: 'notify' | 'park' | 'hold', extra: object = {}): Promise<{ a: TestApp; jobId: string }> {
    const herdr = createFakeHerdrClient({ session: 'jh-test', turns: [WORKING, WORKING], repositories: [`${homedir()}/shed`], checkpoint: capture(loop(4)) });
    const a = await boot(herdr);
    const token = await a.login();
    expect((await a.ui('/ui/api/usage-alerts/rules', { rules: [{ ...RUNAWAY, action, ...extra }] }, { token })).status).toBe(200);
    const job = await a.pull({}, item);
    await a.waitForStatus(job.id, 'running');
    await waitFor(() => herdr.prompts.length > 0, { what: 'the prompt sent' });
    await a.user().engine.checkpoints.take(job.id);
    return { a, jobId: job.id };
  }

  it('raise one alert for a job that loops on one tool call, and only notify by default', async () => {
    const { a, jobId } = await looping('notify');
    await a.user().engine.checkpoints.take(jobId);
    const raised = await a.events('types=usage_alert.raised');
    expect(raised).toHaveLength(1);
    expect(raised[0]!.jobId).toBe(jobId);
    expect(raised[0]!.data).toMatchObject({ rule: 'loop', kind: 'runaway', severity: 'critical', metric: 'calls', windowMinutes: 10, action: 'notify', used: 4, cap: 3, unit: 'calls' });
    expect((await alerts(a))[0]).toMatchObject({ jobId, text: 'The job made 4 model calls in 10 minutes, at the limit of 3 or over it.' });
    expect((await a.job(jobId)).status).toBe('running');
  });

  it('park the job, as the budget pause parks it, when the rule\'s action is park', async () => {
    const { a, jobId } = await looping('park');
    const parked = await a.waitForStatus(jobId, 'parked', 5000);
    expect(parked.budgetPaused?.why).toBe('The job made 4 model calls in 10 minutes, at the limit of 3 or over it. Its rule parks it.');
    expect(await a.events('types=usage_alert.raised')).toHaveLength(1);
  });

  it('raise one alert for the same tool call repeated, by the tool hash the session log gives each call (part 20)', async () => {
    const { a, jobId } = await looping('notify', { metric: 'repeats' });
    await a.user().engine.checkpoints.take(jobId);
    const raised = await a.events('types=usage_alert.raised');
    expect(raised.map((e) => e.data)).toEqual([expect.objectContaining({ rule: 'loop', kind: 'runaway', metric: 'repeats', used: 4, cap: 3, unit: 'calls' })]);
    expect((await alerts(a))[0]).toMatchObject({ jobId, text: 'The job made the same tool call 4 times in 10 minutes, at the limit of 3 or over it.' });
    expect((await a.job(jobId)).status).toBe('running');
    // The events keep the hash, never the tool's input.
    const events = a.user().store.usageEvents.list({ jobId });
    expect(new Set(events.map((e) => e.toolHash)).size).toBe(1);
    expect(events[0]!.toolHash).toMatch(/^[0-9a-f]{16}$/);
    expect(JSON.stringify(raised)).not.toContain('"ls"');
  });

  it('park the job for the same tool call repeated only when the rule\'s action is park (part 20)', async () => {
    const { a, jobId } = await looping('park', { metric: 'repeats' });
    const parked = await a.waitForStatus(jobId, 'parked', 5000);
    expect(parked.budgetPaused?.why).toBe('The job made the same tool call 4 times in 10 minutes, at the limit of 3 or over it. Its rule parks it.');
  });

  it('raise one alert for model calls with no push, and clear it once the job pushes through the hopper (part 21)', async () => {
    const { a, jobId } = await looping('notify', { metric: 'noPush' });
    const raised = await a.events('types=usage_alert.raised');
    expect(raised.map((e) => e.data)).toEqual([expect.objectContaining({ rule: 'loop', kind: 'runaway', metric: 'noPush', used: 4, cap: 3, unit: 'calls' })]);
    expect((await alerts(a))[0]).toMatchObject({ jobId, text: 'The job made 4 model calls with no push in 10 minutes, at the limit of 3 or over it.' });
    // A push after the window's calls: none of them is with no push now.
    a.user().store.events.append({ type: 'github_proxy.done', jobId, data: { requestId: 'push-1', op: 'git.push', repo: 'octo/shed', refs: ['refs/heads/hopper/shed'], heads: ['c'.repeat(40)] } });
    await a.user().engine.checkpoints.take(jobId);
    expect(await a.events('types=usage_alert.cleared')).toHaveLength(1);
    expect(await a.events('types=usage_alert.raised')).toHaveLength(1);
  });

  it('hold new work while its alert is open and nobody acknowledged it, when the rule\'s action is hold (part 11)', async () => {
    const { a, jobId } = await looping('hold');
    const [alert] = await alerts(a);
    expect(alert).toMatchObject({ jobId, action: 'hold', text: 'The job made 4 model calls in 10 minutes, at the limit of 3 or over it. Its rule holds new work in every repository.' });
    expect((await a.job(jobId)).status).toBe('running');
    const next = await a.pull({}, item);
    expect((await a.waitForStatus(next.id, 'held', 5000)).holdReason).toBe(`Held by the usage alert loop: the job ${jobId} made 4 model calls in 10 minutes, at the limit of 3 or over it. Acknowledge or snooze the alert to let new work start.`);
    const token = await a.login();
    expect((await a.ui(`/ui/api/usage-alerts/${alert!.id}`, { action: 'acknowledge' }, { token })).status).toBe(200);
    await waitFor(async () => (await a.job(next.id)).status !== 'held', { what: 'the hold released' });
  });

  it('mark an alert raised in its rule\'s quiet hours quiet (part 8): kept and listed, not sent to the outbound channels', async () => {
    const hour = (h: number) => `${String(((h % 24) + 24) % 24).padStart(2, '0')}:00`;
    const now = new Date().getUTCHours();
    const { a, jobId } = await looping('notify', { quietHours: { from: hour(now - 1), to: hour(now + 2), timeZone: 'UTC' } });
    await a.user().engine.checkpoints.take(jobId);
    const raised = await a.events('types=usage_alert.raised');
    expect(raised).toHaveLength(1);
    expect(raised[0]!.data).toMatchObject({ rule: 'loop', quiet: true });
    expect((await alerts(a))[0]).toMatchObject({ jobId, quiet: true });
    // Part 13: still open when the quiet hours end, it is sent once.
    const c = { store: a.user().store, clock: { now: () => new Date(Date.now() + 3 * 3_600_000) } };
    alertQuietEnded({ ...c, clock: { now: () => new Date() } });
    expect(await a.events('types=usage_alert.quiet_ended')).toHaveLength(0);
    alertQuietEnded(c);
    alertQuietEnded(c);
    const ended = await a.events('types=usage_alert.quiet_ended');
    expect(ended).toHaveLength(1);
    expect(ended[0]!.jobId).toBe(jobId);
    expect(ended[0]!.data).toMatchObject({ alertId: raised[0]!.data.alertId, rule: 'loop', kind: 'runaway', used: 4, cap: 3, raisedAt: expect.any(String) });
    expect(ended[0]!.data).not.toHaveProperty('quiet');
    expect((await alerts(a))[0]!.quietEndedAt).toEqual(expect.any(String));
  });
});
