// Issue #3322: the agent-call audit through the real daemon and the real store. Records from a job agent, a watcher run, a
// question level, a fence and a Jev pick, made through the recorded agent-call API, are listed by GET /api/agent-calls; each
// filter narrows the list, filters combine, a search finds a record by words of its prompt or answer, pages follow their
// cursor, and one record opens with its dialogue as turns. The CLI (`hopper audit`) answers the same. A viewer cannot read the
// audit; an operator reads only the records that name a job; a read Access denies is refused. OpenFGA is the double at its port.
//
// Feature: the agent-call audit
//   Scenario: every part's records, filtered, searched, paged and opened
//   Scenario: the CLI reads the same records
//   Scenario: a viewer, an operator and a read Access denies
import { afterEach, describe, expect, it } from 'vitest';
import { runCli, type CliIo } from '../../src/cli.ts';
import type { AgentCallAuditPage, AgentCallAuditRecord } from '../../src/domain/agent-call-audit.ts';
import type { AgentCallAsk } from '../../src/domain/agent-calls.ts';
import type { Job, UiRole } from '../../src/domain/types.ts';
import { databaseUrlFor } from '../support/database.ts';
import { lanes, startTestApp, tempDbPath, type TestApp } from '../support/app.ts';
import { createFakeAuthorizationServer, type FakeAuthorizationServer } from '../support/fake-authorization-server.ts';
import { createManualSource } from '../support/manual-source.ts';
import { waitFor } from '../support/wait.ts';

const apps: TestApp[] = [];
let cleanup: (() => void) | undefined;

afterEach(async () => {
  for (const a of apps.splice(0)) await a.stop();
  cleanup?.();
  cleanup = undefined;
});

async function boot(): Promise<{ a: TestApp; fga: FakeAuthorizationServer }> {
  const db = tempDbPath();
  cleanup = db.cleanup;
  const fga = createFakeAuthorizationServer();
  const a = await startTestApp({ dbPath: db.dbPath, source: createManualSource(), plugins: { machines: lanes(1) }, seams: { levels: [], authorizationServer: fga } });
  apps.push(a);
  return { a, fga };
}

const hopperActor = { kind: 'hopper' as const };

/**
 * Sleep jobs pulled with recording off until the first runs: the run of a job's agent is a `job` record of its own (issue
 * #3319 part 3), and this test lists only the records it seeds.
 */
async function sleepers(a: TestApp, n: number): Promise<Job[]> {
  const { store } = a.user(), on = { on: true, retentionDays: 30, maxRecordBytes: 1024 * 1024, archiveRetentionDays: 365, readLogRetentionDays: 365 };
  store.settings.setAgentCalls({ ...on, on: false });
  const jobs: Job[] = [];
  for (let i = 0; i < n; i++) jobs.push(await a.pull({ op: 'sleep', ms: 60_000 }));
  await waitFor(() => store.jobs.get(jobs[0]!.id)?.status === 'running', { what: 'the first job running' });
  store.settings.setAgentCalls(on);
  return jobs;
}

/** The five records, made through the recorder as each part makes them: a job agent's, a watcher run's, a question level's, a fence's and a Jev pick's. */
async function seed(a: TestApp, jobId: string, watcherJobId: string): Promise<void> {
  const { agentCalls } = a.user();
  const call = async (ask: AgentCallAsk, text: string, error?: string): Promise<void> => {
    await agentCalls.record(ask, async () => ({ value: 1, text, ...(error ? { error } : {}), use: { input: 10, output: 5, cacheRead: 0, cacheWrite: 0, costUsd: 0.001 } }));
    await new Promise((r) => setTimeout(r, 5)); // each its own start time, so the order is the order made
  };
  const repo = 'acme/parser';
  await call({ class: 'job', caller: { subsystem: 'job', actor: { kind: 'agent', id: jobId } }, callee: { harness: 'claude-code', requestedModel: 'opus' }, scope: { jobId, repo, issue: `${repo}#7`, project: 'core' }, prompt: 'Fix the tokenizer crash' }, 'The tokenizer is fixed.');
  await call({ class: 'supporting', caller: { subsystem: 'room-watcher', actor: hopperActor }, callee: { harness: 'claude-code', requestedModel: 'sonnet' }, scope: { jobId: watcherJobId }, prompt: 'Read the waiting room' }, 'Nothing to wake.');
  await call({ class: 'supporting', caller: { subsystem: 'questions:L1', actor: hopperActor }, callee: { requestedModel: 'haiku' }, scope: { jobId, repo, issue: `${repo}#7` }, prompt: 'Which branch is the base?' }, 'The base is main.');
  await call({ class: 'supporting', caller: { subsystem: 'fencing', actor: hopperActor }, callee: { requestedModel: 'haiku' }, scope: { jobId, repo }, prompt: 'Fence this issue text' }, 'Fenced.', 'the model did not answer');
  await call({ class: 'supporting', caller: { subsystem: 'jev:intake-order', actor: hopperActor }, callee: { provider: 'typesafe' }, prompt: 'Order the intake cards' }, 'Card 2 first.');
}

const list = async (a: TestApp, token: string, query = ''): Promise<{ status: number; body: AgentCallAuditPage }> => {
  const res = await fetch(new URL(`/api/agent-calls${query}`, a.url), { headers: { 'x-hopper-session': token } });
  return { status: res.status, body: await res.json() as AgentCallAuditPage };
};
const callers = (p: AgentCallAuditPage): string[] => p.calls.map((c) => c.caller.subsystem);

/** A session of the admin user with `role`, minted as the operator CLI mints one. */
async function sessionAs(a: TestApp, role: UiRole): Promise<string> {
  const { createUiSessions } = await import('../../src/http/ui/sessions.ts');
  const { loadSignInConfig } = await import('../../src/auth/index.ts');
  const instance = a.app.instance;
  const sessions = createUiSessions({
    repo: instance.uiSessions, clock: { now: () => new Date() },
    signIn: { config: () => loadSignInConfig(instance.signInConfig.read()), checkGateway: async () => ({ ok: false as const, status: 403 as const, error: 'none' }) },
  });
  return sessions.create({ role, identity: { realm: 'cli', subject: role, name: role, groups: [] }, userId: 'admin', lastsMs: 60_000 }).token;
}

async function hopper(a: TestApp, argv: string[]): Promise<{ code: number; out: string; err: string }> {
  const out: string[] = [], err: string[] = [];
  const io: CliIo = { env: { HOPPER_DATABASE_URL: databaseUrlFor(a.dbPath) }, stdin: () => '', out: (x) => out.push(x), err: (x) => err.push(x) };
  const code = await runCli([...argv, '--url', a.url], io);
  return { code, out: out.join(''), err: err.join('') };
}

describe('the agent-call audit (issue #3322)', () => {
  it('lists every part\'s records; filters narrow and combine; search, pages and one record with its dialogue', async () => {
    const { a } = await boot();
    const token = await a.login();
    const [job, watcher] = await sleepers(a, 2) as [Job, Job];
    await seed(a, job.id, watcher.id);

    const all = await list(a, token);
    expect(all.status).toBe(200);
    expect(callers(all.body)).toEqual(['jev:intake-order', 'fencing', 'questions:L1', 'room-watcher', 'job']);
    expect(all.body.next).toBeUndefined();

    expect(callers((await list(a, token, '?caller=questions')).body)).toEqual(['questions:L1']);
    expect(callers((await list(a, token, '?callee=sonnet')).body)).toEqual(['room-watcher']);
    expect(callers((await list(a, token, '?class=job')).body)).toEqual(['job']);
    expect(callers((await list(a, token, '?project=core')).body)).toEqual(['job']);
    expect(callers((await list(a, token, '?repo=ACME/parser')).body)).toEqual(['fencing', 'questions:L1', 'job']);
    expect(callers((await list(a, token, `?job=${watcher.id}`)).body)).toEqual(['room-watcher']);
    expect(callers((await list(a, token, '?issue=acme/parser%237')).body)).toEqual(['questions:L1', 'job']);
    expect(callers((await list(a, token, '?outcome=error')).body)).toEqual(['fencing']);
    expect(callers((await list(a, token, '?until=2000-01-01T00:00:00.000Z')).body)).toEqual([]);
    expect(callers((await list(a, token, '?since=2000-01-01T00:00:00.000Z&class=supporting&repo=acme/parser')).body)).toEqual(['fencing', 'questions:L1']);
    expect(callers((await list(a, token, `?job=${job.id}&callee=haiku&outcome=answered`)).body)).toEqual(['questions:L1']);

    // A search finds a record by words of its prompt, its answer or its error, case ignored; each word must be there.
    expect(callers((await list(a, token, '?q=TOKENIZER')).body)).toEqual(['job']);
    expect(callers((await list(a, token, '?q=base%20main')).body)).toEqual(['questions:L1']);
    expect(callers((await list(a, token, '?q=did%20not%20answer')).body)).toEqual(['fencing']);
    expect(callers((await list(a, token, '?q=tokenizer%20main')).body)).toEqual([]);
    expect((await list(a, token, '?class=other')).status).toBe(400);
    expect((await list(a, token, '?since=yesterday')).status).toBe(400);

    // Pages: two at a time, each after the cursor of the one before, until none is left.
    const seen: string[] = [];
    for (let cursor: string | undefined, n = 0; n < 5; n++) {
      const page = (await list(a, token, `?limit=2${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`)).body;
      seen.push(...callers(page));
      cursor = page.next;
      if (!cursor) break;
    }
    expect(seen).toEqual(callers(all.body));

    const id = all.body.calls.find((c) => c.caller.subsystem === 'job')!.id;
    const res = await fetch(new URL(`/api/agent-calls/${id}`, a.url), { headers: { 'x-hopper-session': token } });
    expect(res.status).toBe(200);
    const one = await res.json() as AgentCallAuditRecord;
    expect(one.call).toMatchObject({ id, class: 'job', outcome: 'answered', scope: { jobId: job.id }, use: { costUsd: 0.001 } });
    expect(one.dialogue!.turns[0]).toMatchObject({ prompt: 'Fix the tokenizer crash', parts: [{ kind: 'text', text: 'The tokenizer is fixed.' }] });
    expect((await fetch(new URL('/api/agent-calls/nope', a.url), { headers: { 'x-hopper-session': token } })).status).toBe(404);

    // The CLI answers the same records with the same filters.
    const cli = await hopper(a, ['audit', 'calls', '--repo', 'acme/parser', '--class', 'supporting']);
    expect(cli.code).toBe(0);
    expect(callers(JSON.parse(cli.out) as AgentCallAuditPage)).toEqual(['fencing', 'questions:L1']);
    const shown = await hopper(a, ['audit', 'show', id]);
    expect(shown.code).toBe(0);
    expect(JSON.parse(shown.out)).toEqual(one);
  });

  it('refuses a viewer; an operator reads only the calls that name a job; a read Access denies is refused', async () => {
    const { a, fga } = await boot();
    const [job] = await sleepers(a, 1) as [Job];
    await seed(a, job.id, job.id);
    const jev = (await list(a, await a.login(), '?caller=jev')).body.calls[0]!.id;

    const viewer = await sessionAs(a, 'viewer');
    expect((await list(a, viewer)).status).toBe(403);
    expect((await fetch(new URL(`/api/agent-calls/${jev}`, a.url), { headers: { 'x-hopper-session': viewer } })).status).toBe(403);

    const operator = await sessionAs(a, 'operator');
    const seen = await list(a, operator);
    expect(seen.status).toBe(200);
    expect(callers(seen.body)).toEqual(['fencing', 'questions:L1', 'room-watcher', 'job']);
    expect((await fetch(new URL(`/api/agent-calls/${jev}`, a.url), { headers: { 'x-hopper-session': operator } })).status).toBe(403);

    fga.reachable = false;
    expect((await list(a, operator)).status).toBe(403);
  });
});
