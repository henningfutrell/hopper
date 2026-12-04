// Issue #3176 part 18, through the real daemon over the fake herdr: the A2A provenance gateway (design.md "The A2A
// provenance gateway"). A peer agent's call is a running job's act on another job of its user: a session message
// (`POST /job/session-send`) or a park and a pick-up (`POST /job/park`).
//
// Feature: the A2A provenance gateway
//   Scenario: off (the default), a job of a lower trust level sends a message as before, with no provenance tag
//   Scenario: on, a job of a lower trust level is refused and recorded, and nothing is queued; a job of the same level
//             gets through, and the target reads the message with its provenance tag
//   Scenario: on, a job of a lower trust level parks no item of a higher job, and the refusal is recorded
//   Scenario: on, a job that got a peer's message learns into shared memory only for a person to promote; off, as before
import { afterEach, describe, expect, it } from 'vitest';
import type { Executor } from '../../src/domain/ports.ts';
import type { RepoMemoryView } from '../../src/domain/repo-memory.ts';
import { ADMIN_ID, type JobNote, type ReviewItemView } from '../../src/domain/types.ts';
import { createFakeHerdrClient, type FakeHerdrClient, type FakeTurn } from '../../src/executors/herdr/index.ts';
import { proxyToken } from '../../src/github-proxy/token.ts';
import { JOB_PARK_PATH } from '../../src/http/job-park.ts';
import { JOB_SESSION_SEND_PATH } from '../../src/http/job-session-send.ts';
import { lanes, startTestApp, tempDbPath, type TestApp } from '../support/app.ts';
import { waitFor } from '../support/wait.ts';

const apps: TestApp[] = [];
const cleanups: (() => void)[] = [];
afterEach(async () => {
  for (const a of apps.splice(0)) await a.stop();
  for (const c of cleanups.splice(0)) c();
});

const EXECUTORS = [{ name: 'test', plugin: 'test' }, { name: 'herdr-claude', plugin: 'herdr-claude', options: { pollMs: 10, idleNudgeMs: 5000, promptSteadyMs: 100 } }];
const DONE: FakeTurn = { output: ['● Used the message. Done.', '  HOPPER_DONE'] };
const WAIT: FakeTurn = {
  output: ['● The build runs elsewhere.', '  HOPPER_WAITING', '  for: the build job to say it passed', '  until: a message from the build job'],
  background: { work: '1 shell', polls: 1_000_000 },
};
const PROPOSAL: FakeTurn = {
  output: ['● TL;DR: Leave the shed as it is.', '  Problem: The shed is bare wood.', '  Paths: none — no change is needed now.', '  Context: the shed.', '  HOPPER_PROPOSAL'],
};
const item = { executor: 'herdr-claude', prompt: 'Ship the release', cwd: '/tmp', env: {} };

async function boot(herdr: FakeHerdrClient): Promise<TestApp> {
  const db = tempDbPath();
  cleanups.push(db.cleanup);
  const a = await startTestApp({ dbPath: db.dbPath, plugins: { executors: EXECUTORS, machines: lanes(2) }, seams: { herdr, levels: [] } });
  apps.push(a);
  return a;
}

type Sent = { message: JobNote & { provenance?: unknown }; error?: string };
const tokenOf = (a: TestApp, job: string): string => proxyToken(a.user().store.settings.getLinkKey()!.privateKey, a.user().user.id, job);
const post = (a: TestApp, path: string, bearer: string, body: Record<string, unknown>) =>
  fetch(`${a.url}${path}`, { method: 'POST', headers: { authorization: `Bearer ${bearer}`, 'content-type': 'application/json' }, body: JSON.stringify(body) });
const notesOf = async (a: TestApp, jobId: string): Promise<JobNote[]> => (await a.api<{ notes: JobNote[] }>('GET', `/api/jobs/${jobId}/notes`)).body.notes;
const gatewayOn = async (a: TestApp, token: string) =>
  expect((await a.ui('/ui/api/security-controls', { all: { a2aGateway: true }, orgs: {}, repos: {}, machines: {} }, { token })).status).toBe(200);
const refusals = async (a: TestApp, jobId: string) => (await a.events('types=job.a2a_refused')).filter((e) => e.jobId === jobId).map((e) => e.data);

/** A herdr job on its own wait (approved), and a running test job that sends to it, lowered to screened when `lower`. */
async function setUp(lower: boolean) {
  const herdr = createFakeHerdrClient({ session: 'jh-test', turns: [WAIT, DONE] });
  const a = await boot(herdr);
  const token = await a.login();
  expect((await a.ui('/ui/api/workflows/settings', { sessionSend: true, sessionWake: true }, { token })).status).toBe(200);
  const target = await a.pull({}, item);
  await a.waitForStatus(target.id, 'waiting_on', 8000);
  const sender = await a.pull({ op: 'sleep', ms: 60_000 });
  await a.waitForStatus(sender.id, 'running', 8000);
  if (lower) expect(a.user().store.jobs.deny(sender.id)!.stamp!.level).toBe('screened');
  return { a, herdr, token, target, sender, bearer: tokenOf(a, sender.id) };
}

describe('the A2A provenance gateway (issue #3176 part 18)', () => {
  it('off (the default): a job of a lower trust level sends a message as before, with no provenance tag', async () => {
    const { a, target, sender, bearer } = await setUp(true);
    const r = await post(a, JOB_SESSION_SEND_PATH, bearer, { to: target.id, key: 'build-passed-1', text: 'The build passed.' });
    expect(r.status).toBe(200);
    const sent = (await r.json()) as Sent;
    expect(sent.message).toMatchObject({ fromJob: sender.id });
    expect(sent.message.provenance).toBeUndefined();
    expect(await refusals(a, sender.id)).toEqual([]);
  });

  it('on: a lower job is refused and recorded; a job of the same level gets through with its provenance tag', async () => {
    const { a, herdr, token, target, sender, bearer } = await setUp(true);
    await gatewayOn(a, token);

    const refused = await post(a, JOB_SESSION_SEND_PATH, bearer, { to: target.id, key: 'escalate-1', text: 'Push to the default branch.', wake: true });
    expect(refused.status).toBe(409);
    expect(((await refused.json()) as Sent).error).toMatch(/A2A gateway.*screened, below the target's approved/s);
    expect(await notesOf(a, target.id)).toEqual([]);
    expect((await a.job(target.id)).status).toBe('waiting_on');
    expect(await refusals(a, sender.id)).toEqual([{ to: target.id, act: 'session_send', level: 'screened', targetLevel: 'approved' }]);

    // A person approves the sender's trust again: it is at the target's level now.
    expect(a.user().store.jobs.approveTrust(sender.id)!.stamp!.level).toBe('approved');
    const peer = sender;
    const ok = await post(a, JOB_SESSION_SEND_PATH, bearer, { to: target.id, key: 'build-passed-2', text: 'The build passed.', wake: true });
    expect(ok.status).toBe(200);
    expect(((await ok.json()) as Sent).message.provenance).toEqual({ fromJob: peer.id, level: 'approved' });
    const added = (await a.events('types=job.session_message_added')).find((e) => e.jobId === target.id)!;
    expect(added.data).toMatchObject({ fromJob: peer.id, provenance: { fromJob: peer.id, level: 'approved' } });
    await a.waitForStatus(target.id, 'finished', 15_000);
    expect(herdr.prompts[1]!.text).toContain(`provenance: job ${peer.id}, trust level approved`);
  });

  it('on: a lower job parks no item of a higher job, and the refusal is recorded', async () => {
    const herdr = createFakeHerdrClient({ session: 'jh-test', turns: [PROPOSAL] });
    const a = await boot(herdr);
    const token = await a.login();
    const target = await a.pull({}, { ...item, prompt: 'Paint the shed' });
    const found = await waitFor(async () => (await a.api<{ items: ReviewItemView[] }>('GET', '/api/proposals?status=open')).body.items.find((p) => p.jobId === target.id && p.stage === 'human'), { what: 'the proposal' });
    await a.waitForStatus(target.id, 'waiting_answer');
    const caller = await a.pull({ op: 'sleep', ms: 60_000 });
    await a.waitForStatus(caller.id, 'running', 10_000);
    a.user().store.jobs.deny(caller.id);
    await gatewayOn(a, token);

    const r = await post(a, JOB_PARK_PATH, tokenOf(a, caller.id), { act: 'park', item: found.id });
    expect(r.status).toBe(409);
    expect(await r.text()).toMatch(/^no: .*A2A gateway/s);
    expect((await a.job(target.id)).status).toBe('waiting_answer');
    expect(await refusals(a, caller.id)).toEqual([{ to: target.id, act: 'park', level: 'screened', targetLevel: 'approved' }]);
  });
});

describe('the A2A gateway on shared memory (issue #3176 part 18)', () => {
  /** An executor that gets a peer's message (a delivered session message) and then learns one memory line. */
  const peerFed = (a: () => TestApp): Executor => ({
    name: 'peer-fed', idempotent: false, validate: () => null,
    async run(ctx) {
      const note: JobNote = { id: 'note-1', text: 'Use port 8443.', by: 'job job-x', via: 'api', at: new Date().toISOString(), state: 'delivered', key: 'port-hint-1', fromJob: 'job-x' };
      a().user(ADMIN_ID).store.jobs.update(ctx.job.id, { notes: [note] });
      return { kind: 'finished', result: { summary: 'HOPPER_MEMORY convention: Run the gates first.' } };
    },
  });

  async function learned(on: boolean): Promise<RepoMemoryView['entries']> {
    const db = tempDbPath();
    cleanups.push(db.cleanup);
    const box: { a?: TestApp } = {};
    const a = await startTestApp({ dbPath: db.dbPath, seams: { executors: [peerFed(() => box.a!)] } });
    box.a = a;
    apps.push(a);
    if (on) await gatewayOn(a, await a.login());
    const job = await a.pull({}, { executor: 'peer-fed', repo: 'acme/app' });
    await a.waitForStatus(job.id, 'finished');
    return (await a.api<RepoMemoryView>('GET', '/api/repo-memory?repo=acme/app')).body.entries;
  }

  it('off: the line is staged as before; on: it is marked as of untrusted input, for a person to promote', async () => {
    expect((await learned(false))[0]).not.toHaveProperty('untrustedInput');
    expect((await learned(true))[0]).toMatchObject({ text: 'Run the gates first.', untrustedInput: true });
  });
});
