// Routing policy (issue #3020): the hopper's admin saves org rules, the user saves user rules; at intake a job's model
// stays within every layer's guardrails, a user rule narrows and never widens, an admin's override widens for its user
// until it expires, a guardrail that leaves no model refuses the job with its reason, and every change is a version and a
// `routing_policy.changed` event that a rollback can return to. With no rule, nothing changes. Real daemon, test executor.
import { afterEach, describe, expect, it } from 'vitest';
import type { RoutingPolicyRecord } from '../../src/domain/routing-policy.ts';
import { ADMIN_ID } from '../../src/domain/types.ts';
import type { Job } from '../../src/domain/types.ts';
import { startTestApp, tempDbPath, type TestApp } from '../support/app.ts';
import { waitFor } from '../support/wait.ts';

const apps: TestApp[] = [];
const cleanups: (() => void)[] = [];

async function boot(): Promise<TestApp> {
  const db = tempDbPath();
  cleanups.push(db.cleanup);
  const a = await startTestApp({ dbPath: db.dbPath });
  apps.push(a);
  return a;
}

afterEach(async () => {
  for (const a of apps.splice(0)) await a.stop();
  for (const c of cleanups.splice(0)) c();
});

const ORG = [{ name: 'ceiling', layer: 'org', guard: { models: ['sonnet', 'opus'], jobCostUsd: 20 } }];
const policy = async (a: TestApp) => (await a.api<{ org: RoutingPolicyRecord; user: RoutingPolicyRecord }>('GET', '/api/routing-policy')).body;

describe('routing policy', () => {
  it('changes nothing with no rule', async () => {
    const a = await boot();
    expect(await policy(a)).toMatchObject({ org: { version: 0, rules: [] }, user: { version: 0, rules: [] } });
    const job = await a.pull({ op: 'echo' }, { title: 'Fix a typo', repo: 'owner/a' });
    expect(job.spec.routingPolicy).toBeUndefined();
    expect(job.spec.payload.model).toBeUndefined();
  });

  it('keeps a job within the org guardrails, lets a user rule narrow them, and records why', async () => {
    const a = await boot();
    const token = await a.login();
    expect((await a.ui('/ui/api/routing-policy/org', { rules: ORG }, { token })).status).toBe(200);
    const first = await a.pull({ op: 'echo' }, { title: 'Fix a typo', repo: 'owner/a', model: 'haiku' });
    expect(first.spec.payload.model).toBe('sonnet');
    expect(first.spec.routingPolicy).toMatchObject({ model: 'sonnet', budget: { jobCostUsd: 20 }, fired: [{ layer: 'org', rule: 'ceiling', kind: 'guardrail' }], versions: { org: 1, user: 0 } });
    // a user rule that tries to widen only narrows
    expect((await a.ui('/ui/api/routing-policy/user', { rules: [{ name: 'mine', layer: 'user', guard: { models: ['*'], jobCostUsd: 50 } }] }, { token })).status).toBe(200);
    const second = await a.pull({ op: 'echo' }, { title: 'Fix another typo', repo: 'owner/a', model: 'haiku' });
    expect(second.spec.routingPolicy).toMatchObject({ model: 'sonnet', budget: { jobCostUsd: 20 } });
    const changes = await a.events('types=routing_policy.changed');
    expect(changes.map((e) => e.data)).toEqual(expect.arrayContaining([
      expect.objectContaining({ scope: 'org', version: 1, change: 'rules', from: { rules: [], overrides: [] } }),
      expect.objectContaining({ scope: 'user', version: 1, change: 'rules' }),
    ]));
    const queued = (await a.events('types=job.queued')).find((e) => e.jobId === first.id)!;
    expect(queued.data).toMatchObject({ spec: { routingPolicy: { model: 'sonnet' } } });
  });

  it('takes a direct job\'s own rule as the job layer: it narrows, and its preferences win (part 6)', async () => {
    const a = await boot();
    const token = await a.login();
    await a.ui('/ui/api/routing-policy/org', { rules: [{ name: 'ceiling', layer: 'org', guard: { models: ['sonnet', 'opus'] }, prefer: { effort: 'low' } }] }, { token });
    const submit = (routingPolicy: object) => a.ui<{ job: Job }>('/ui/api/direct-jobs', { title: 'Paint', brief: 'Paint the shed', executor: 'test', routingPolicy }, { token });
    const made = await submit({ guard: { models: ['sonnet', '*'] }, prefer: { efficient: 'sonnet', effort: 'high' } });
    expect(made.status).toBe(200);
    expect(made.body.job.spec.routingPolicy).toMatchObject({ model: 'sonnet', effort: { value: 'high', applied: false } });
    expect(made.body.job.spec.routingPolicy?.fired).toEqual(expect.arrayContaining([{ layer: 'job', rule: 'api', kind: 'guardrail' }, { layer: 'job', rule: 'api', kind: 'preference' }]));
    // a job rule that tries to widen only narrows: the org ceiling still holds
    const wide = await submit({ guard: { models: ['*'] }, prefer: { efficient: 'haiku', frontier: 'haiku' } });
    expect(wide.body.job.spec.routingPolicy?.model).not.toBe('haiku');
    expect((await submit({ guard: { dayTokens: 10 } })).status).toBe(400);
  });

  it('takes a job rule in the dry run: it narrows the layers above and its preferences win; a bad one is refused (part 9)', async () => {
    const a = await boot();
    const token = await a.login();
    await a.ui('/ui/api/routing-policy/org', { rules: [{ name: 'ceiling', layer: 'org', guard: { models: ['sonnet', 'opus'] }, prefer: { effort: 'low' } }] }, { token });
    const dry = (job: object | string) => a.api<{ outcome: { ok: boolean; refused?: string; decision?: { model: string; effort?: { value: string } } }; effective: { fired: unknown[] } }>(
      'GET', `/api/routing-policy/dry-run?repo=owner/a&model=haiku&routingPolicy=${encodeURIComponent(typeof job === 'string' ? job : JSON.stringify(job))}`);
    const narrowed = await dry({ guard: { models: ['sonnet'] }, prefer: { effort: 'high' } });
    expect(narrowed.status).toBe(200);
    expect(narrowed.body.outcome).toMatchObject({ ok: true, decision: { model: 'sonnet', effort: { value: 'high' } } });
    expect(narrowed.body.effective.fired).toEqual(expect.arrayContaining([{ layer: 'job', rule: 'api', kind: 'guardrail' }, { layer: 'job', rule: 'api', kind: 'preference' }]));
    // the job rule cannot widen the org ceiling
    expect((await dry({ guard: { models: ['*'] }, prefer: { efficient: 'haiku', frontier: 'haiku' } })).body.outcome).toMatchObject({ ok: false, refused: expect.stringContaining('org/ceiling allows sonnet, opus') });
    expect((await dry('{')).status).toBe(400);
    expect((await dry({ guard: { dayTokens: 10 } })).status).toBe(400);
  });

  it('refuses a job when the guardrails leave no model, with the reason', async () => {
    const a = await boot();
    const token = await a.login();
    await a.ui('/ui/api/routing-policy/org', { rules: [{ name: 'only-opus', layer: 'org', guard: { models: ['opus'], frontier: false } }] }, { token });
    const job = await a.pull({ op: 'echo' }, { title: 'Fix a typo', repo: 'owner/a' });
    expect(job.status).toBe('failed');
    expect(job.error).toMatch(/Routing policy allows no model for this job: org\/only-opus allows opus/);
  });

  it('widens the org layer for one user by an admin override until it expires, and removes it', async () => {
    const a = await boot();
    const token = await a.login();
    await a.ui('/ui/api/routing-policy/org', { rules: [{ name: 'ceiling', layer: 'org', guard: { models: ['sonnet'] } }] }, { token });
    const me = ADMIN_ID;
    const past = new Date(Date.now() - 60_000).toISOString(), soon = new Date(Date.now() + 3_600_000).toISOString();
    expect((await a.ui('/ui/api/routing-policy/overrides', { name: 'opus', user: me, widen: { models: ['opus'] }, reason: 'a hard migration', expires: past }, { token })).status).toBe(400);
    const r = await a.ui<RoutingPolicyRecord>('/ui/api/routing-policy/overrides', { name: 'opus', user: me, widen: { models: ['opus'] }, reason: 'a hard migration', expires: soon }, { token });
    expect(r.status).toBe(200);
    expect(r.body.overrides).toEqual([expect.objectContaining({ name: 'opus', reason: 'a hard migration', expires: soon })]);
    const job = await a.pull({ op: 'echo' }, { title: 'Fix a typo', repo: 'owner/a', model: 'opus' });
    expect(job.spec.routingPolicy?.model).toBe('opus');
    expect(job.spec.routingPolicy?.fired).toContainEqual({ layer: 'org', rule: 'opus', kind: 'override' });
    const granted = (await a.events('types=routing_policy.changed')).find((e) => (e.data as { change: string }).change === 'override_granted');
    expect(granted?.data).toMatchObject({ scope: 'org', to: { overrides: [{ name: 'opus', expires: soon }] } });
    expect((await a.ui('/ui/api/routing-policy/overrides/remove', { name: 'opus' }, { token })).status).toBe(200);
    expect((await a.ui('/ui/api/routing-policy/overrides/remove', { name: 'opus' }, { token })).status).toBe(404);
    const after = await a.pull({ op: 'echo' }, { title: 'Fix another typo', repo: 'owner/a', model: 'opus' });
    expect(after.spec.routingPolicy?.model).toBe('sonnet');
  });

  it('rolls a record back to a kept version, as a new version, and answers a dry run', async () => {
    const a = await boot();
    const token = await a.login();
    await a.ui('/ui/api/routing-policy/org', { rules: ORG }, { token });
    await a.ui('/ui/api/routing-policy/org', { rules: [] }, { token });
    const back = await a.ui<RoutingPolicyRecord>('/ui/api/routing-policy/org/rollback', { version: 1 }, { token });
    expect(back.body).toMatchObject({ version: 3, rules: [{ name: 'ceiling' }] });
    expect((await a.ui('/ui/api/routing-policy/org/rollback', { version: 9 }, { token })).status).toBe(404);
    const dry = await a.api<{ outcome: { ok: boolean; decision: { model: string } } }>('GET', '/api/routing-policy/dry-run?repo=owner/a&model=haiku');
    expect(dry.body.outcome).toMatchObject({ ok: true, decision: { model: 'sonnet' } });
    expect((await policy(a)).org.history.map((h) => h.version)).toEqual([1, 2, 3]);
  });
  it('starts a job on its strategy\'s model, moves the item to the frontier model after a failure, and records a shadow run that changes nothing (part 3)', async () => {
    const a = await boot();
    const token = await a.login();
    const rules = [{ name: 'cheap-first', layer: 'user', prefer: { strategy: 'escalation', shadow: { strategy: 'fixed', sample: 1 } } }];
    expect((await a.ui('/ui/api/routing-policy/user', { rules }, { token })).status).toBe(200);
    const first = await a.pull({ op: 'fail', ms: 0, message: 'tests fail' }, { title: 'Fix a typo', repo: 'owner/a' });
    expect(first.spec.payload.model).toBe('sonnet');
    expect(first.spec.routingPolicy).toMatchObject({ model: 'sonnet', strategy: { name: 'escalation', side: 'efficient', applied: true }, shadow: { strategy: 'fixed', model: '', side: 'frontier', same: false } });
    const queued = (await a.events('types=job.queued')).find((e) => e.jobId === first.id)!;
    expect(queued.data).toMatchObject({ spec: { routingPolicy: { strategy: { name: 'escalation' }, shadow: { strategy: 'fixed' } } } });
    await a.waitForStatus(first.id, 'failed', 10_000);
    expect((await a.ui(`/ui/api/jobs/${first.id}/rerun`, {}, { token })).status).toBe(202);
    const next = await waitFor(async () => (await a.api<{ jobs: Job[] }>('GET', '/api/jobs?limit=1000')).body.jobs.find((j) => j.rerunOf === first.id), { what: 'the next job', timeoutMs: 10_000 });
    expect(next.spec.routingPolicy).toMatchObject({ model: '', strategy: { name: 'escalation', side: 'frontier', escalated: true } });
    expect(next.spec.payload.model).toBeUndefined();
  });
});

// Part 5: a guardrail's day and month caps. The org rule's counts all the user's jobs; a project rule's, the jobs of the
// repositories it matches. A waiting job is held while a cap it is under is reached, and starts once an admin raises it.
describe('routing policy budgets', () => {
  /** 1,610 tokens of today, in the ledger of a job of owner/a that ended. */
  async function spent(a: TestApp): Promise<void> {
    const job = await a.pull({ op: 'echo' }, { title: 'Paint the shed', repo: 'owner/a' });
    await a.waitForStatus(job.id, 'finished', 5000);
    const now = new Date().toISOString();
    a.user().store.tokenLedger.put(job.id, 'session-1', { models: [{ model: 'claude-opus-5-5', turns: 1, input: 10, output: 100, cacheRead: 1000, cacheWrite: 500 }], first: now, last: now }, { readAt: now });
  }

  it('holds the jobs a reached project cap covers, and only those; raised, they start', async () => {
    const a = await boot();
    const token = await a.login();
    await spent(a);
    const rules = (dayTokens: number) => [{ name: 'shed', layer: 'project', match: { repo: 'owner/a' }, guard: { dayTokens } }];
    expect((await a.ui('/ui/api/routing-policy/org', { rules: rules(1000) }, { token })).status).toBe(200);
    const same = await a.pull({ op: 'echo' }, { title: 'Paint the door', repo: 'owner/a' });
    const other = await a.pull({ op: 'echo' }, { title: 'Paint the gate', repo: 'owner/b' });
    expect(same.spec.routingPolicy).toMatchObject({ spend: [{ layer: 'project', rule: 'shed', scope: 'project', repo: 'owner/a', period: 'day', unit: 'tokens', limit: 1000 }] });
    await a.waitForStatus(other.id, 'finished', 5000);
    expect((await a.waitForStatus(same.id, 'held', 5000)).holdReason).toMatch(/^Held by the routing policy: guardrail project\/shed caps the day of owner\/a at 1,000 tokens, and their jobs used it on \d{4}-\d{2}-\d{2} \(UTC\)\./);
    await a.ui('/ui/api/routing-policy/org', { rules: rules(5000) }, { token });
    await a.waitForStatus(same.id, 'finished', 5000);
  });
});
