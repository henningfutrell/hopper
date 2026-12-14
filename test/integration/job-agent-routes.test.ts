// The `job` caller of the agent routes (issue #3329 part 4) through the real daemon: by default a job runs as before the
// map and keeps the entry that picked its agent; an admin's edited entry names the job's model, with model routing off or
// on (the entry of the model choice); the routing policy's guardrails block it and the job takes the fallback, with why;
// a job on an executor model routing does not route, or whose item names its model, takes no route. The job's run keeps
// the entry on its `job` agent-call record (part 5).
import { afterEach, describe, expect, it } from 'vitest';
import type { ModelRoutingSettings } from '../../src/domain/model-routing.ts';
import { ADMIN_ID } from '../../src/domain/types.ts';
import { startTestApp, tempDbPath, type TestApp } from '../support/app.ts';
import { waitFor } from '../support/wait.ts';

const apps: TestApp[] = [];
const cleanups: (() => void)[] = [];

afterEach(async () => {
  await Promise.all(apps.splice(0).map((a) => a.stop()));
  for (const c of cleanups.splice(0)) c();
});

async function boot(): Promise<{ a: TestApp; token: string }> {
  const db = tempDbPath();
  cleanups.push(db.cleanup);
  const a = await startTestApp({ dbPath: db.dbPath });
  apps.push(a);
  const token = await a.login();
  return { a, token };
}

const CLAUDE = { harness: 'claude-code', provider: 'anthropic' };
const routing = (a: TestApp, token: string, body: Partial<ModelRoutingSettings>) => a.ui('/ui/api/model-routing', body, { token });
const edit = (a: TestApp, token: string, tier: 'cheap' | 'strong', model: string, fallback?: string) =>
  a.ui('/ui/api/agent-routes', { caller: 'job', tier, agent: { ...CLAUDE, model }, ...(fallback ? { fallback: { ...CLAUDE, model: fallback } } : {}) }, { token });

describe('the job agent route', () => {
  it('leaves a job as before the map by default, and keeps the entry on the job', async () => {
    const { a, token } = await boot();
    expect((await routing(a, token, { executors: ['scripted'] })).status).toBe(200);
    const job = await a.pull({ op: 'echo' }, { title: 'Fix a typo', repo: 'owner/a' });
    expect(job.spec.payload.model).toBeUndefined();
    expect(job.spec.agentRoute).toEqual({ caller: 'job', tier: 'strong', entry: 'job', source: 'default', agent: CLAUDE });
    const queued = (await a.events('types=job.queued')).find((e) => e.jobId === job.id)!;
    expect(queued.data).toMatchObject({ spec: { agentRoute: { entry: 'job', source: 'default' } } });
  });

  it('runs a job on the edited entry\'s model, with model routing off or on', async () => {
    const { a, token } = await boot();
    await routing(a, token, { executors: ['scripted'] });
    expect((await edit(a, token, 'strong', 'opus')).status).toBe(200);
    expect((await edit(a, token, 'cheap', 'haiku')).status).toBe(200);
    const off = await a.pull({ op: 'echo' }, { title: 'Fix a typo', repo: 'owner/a' });
    expect(off.spec.payload.model).toBe('opus');
    expect(off.spec.agentRoute).toMatchObject({ tier: 'strong', source: 'edited', agent: { model: 'opus' } });

    await routing(a, token, { on: true, executors: ['scripted'] });
    const simple = await a.pull({ op: 'echo' }, { title: 'Fix a typo', body: 'One word is wrong.', repo: 'owner/a' });
    expect(simple.spec.modelRoute).toMatchObject({ choice: 'cheap', model: 'haiku' });
    expect(simple.spec.payload.model).toBe('haiku');
    expect(simple.spec.agentRoute).toMatchObject({ tier: 'cheap', source: 'edited', agent: { model: 'haiku' } });
  });

  it('takes the fallback when the routing policy does not allow the agent, and says why', async () => {
    const { a, token } = await boot();
    await routing(a, token, { executors: ['scripted'] });
    await edit(a, token, 'strong', 'opus', 'sonnet');
    await a.ui('/ui/api/routing-policy/org', { rules: [{ name: 'ceiling', layer: 'org', guard: { models: ['sonnet'] } }] }, { token });
    const job = await a.pull({ op: 'echo' }, { title: 'Fix a typo', repo: 'owner/a' });
    expect(job.spec.payload.model).toBe('sonnet');
    expect(job.spec.agentRoute).toEqual({
      caller: 'job', tier: 'strong', entry: 'job', source: 'edited', agent: { ...CLAUDE, model: 'sonnet' },
      fallback: { reason: 'the routing policy does not allow model opus' },
    });
    // The job's run keeps the entry on its agent-call record (part 5): the attribution of the audit.
    const { agent: _agent, ...route } = job.spec.agentRoute!;
    const run = await waitFor(() => a.user(ADMIN_ID).store.agentCalls.list({ jobId: job.id, subsystem: 'job', class: 'job' })[0], { what: 'the run\'s job record' });
    expect(run.route).toEqual(route);
  });

  it('routes no job on an executor model routing does not route, nor one whose item names its model', async () => {
    const { a, token } = await boot();
    await edit(a, token, 'strong', 'opus');
    const other = await a.pull({ op: 'echo' }, { title: 'Fix a typo', repo: 'owner/a' });
    expect(other.spec.agentRoute).toBeUndefined();
    expect(other.spec.payload.model).toBeUndefined();
    await routing(a, token, { executors: ['scripted'] });
    const own = await a.pull({ op: 'echo' }, { title: 'Fix a typo', repo: 'owner/a', model: 'sonnet' });
    expect(own.spec.agentRoute).toBeUndefined();
    expect(own.spec.payload.model).toBe('sonnet');
  });
});
