// Repository memory's last provenance and vetting signals (issue #3174 part 8, design.md "Provenance and rollback",
// "Quarantine before promotion"): a job's entry keeps the sign-in identity of the person whose approval of its request card
// started it (`jobIdentity`); a landing batch's culprit — its job's merged pull request reverted, or a fix issue filed for
// it — retracts every entry its job learned, promoted or not, while `retractOnCulprit` is on; and with
// `promoteCorroborations` set and the approval step off, a staged entry later jobs of the same store learned again on their
// own is promoted by the introspection.
import { afterEach, describe, expect, it } from 'vitest';
import type { Executor } from '../../src/domain/ports.ts';
import type { MemoryEntry, RepoMemoryView } from '../../src/domain/repo-memory.ts';
import { keepGrades } from '../../src/engine/grades.ts';
import { startTestApp, tempDbPath, type TestApp } from '../support/app.ts';
import { waitFor } from '../support/wait.ts';

let t: TestApp | undefined;
let cleanup: (() => void) | undefined;

afterEach(async () => {
  await t?.stop();
  t = undefined;
  cleanup?.();
});

const memo: Executor = {
  name: 'memo', idempotent: false, validate: () => null,
  async run(ctx) {
    const { message } = JSON.parse(String(ctx.job.spec.payload.prompt)) as { message?: string };
    return { kind: 'finished', result: { summary: message ?? '' } };
  },
};

async function start(settings?: Record<string, unknown>) {
  const db = tempDbPath();
  cleanup = db.cleanup;
  t = await startTestApp({ dbPath: db.dbPath, seams: { executors: [memo] } });
  const token = await t.login();
  // The engine's first grade pass runs at its first tick: wait for it, so it promotes no entry of the jobs below.
  const app = t;
  await waitFor(async () => app.user().store.grades.cursor() !== undefined, { what: 'the first grade pass' });
  if (settings) {
    const saved = await t.ui('/ui/api/repo-memory/settings', { settings, version: (await view(t)).version }, { token });
    expect(saved.status).toBe(200);
  }
  return { a: t, token };
}

async function runJob(a: TestApp, message: string, over: Record<string, unknown> = {}): Promise<string> {
  const job = await a.pull({ message }, { executor: 'memo', repo: 'acme/app', ...over });
  await a.waitForStatus(job.id, 'finished');
  return job.id;
}

const view = async (a: TestApp, query = '') => (await a.api<RepoMemoryView>('GET', `/api/repo-memory${query}`)).body;
const entriesOf = async (a: TestApp, jobId: string): Promise<MemoryEntry[]> => (await view(a, `?job=${jobId}`)).entries;

/** Job `jobId`'s pull request merged, then a landing batch made it its culprit: reverted, or a fix issue filed for it. */
function culprit(a: TestApp, jobId: string, pr: number, then: 'reverted' | 'fix issue'): void {
  const events = a.user().store.events;
  const at = { repo: 'acme/app', tip: 'b'.repeat(40), sha: 'c'.repeat(40) };
  events.append({ type: 'job.pull_request_merged', jobId, data: { pullRequest: `https://github.com/acme/app/pull/${pr}`, part: false } });
  if (then === 'reverted') {
    events.append({ type: 'landing_batch.revert_opened', data: { ...at, culpritPullRequest: pr, pullRequest: pr + 100, url: `https://github.com/acme/app/pull/${pr + 100}` } });
    events.append({ type: 'landing_batch.reverted', data: { ...at, pullRequest: pr + 100, url: `https://github.com/acme/app/pull/${pr + 100}` } });
  } else {
    events.append({ type: 'landing_batch.culprit', data: { repo: 'acme/app', tested: 'dev', tip: at.tip, index: 0, sha: at.sha, pullRequest: pr, checks: [], reason: 'its checks failed', results: [] } });
    events.append({ type: 'landing_batch.fix_filed', data: { ...at, issue: pr + 200, url: `https://github.com/acme/app/issues/${pr + 200}` } });
  }
}

describe('repository memory: the job\'s acting identity, culprits and introspection (issue #3174 part 8)', () => {
  it('a job of an approved request card keeps the identity of the person who approved it on each entry it learned', async () => {
    const { a } = await start();
    const key = 'https://github.com/acme/app/issues/9';
    a.user().store.events.append({
      type: 'source.request_approved',
      data: { source: 'manual', key, hash: 'a'.repeat(64), author: 'stranger', person: 'Pat', via: 'ui', identity: { realm: 'corp', subject: 'pat-1' }, actors: [] },
    });
    const approved = await runJob(a, 'HOPPER_MEMORY convention: Run the gates first.', { key, origin: 'approved' });
    expect(await entriesOf(a, approved)).toEqual([expect.objectContaining({ jobIdentity: { realm: 'corp', subject: 'pat-1' }, trust: 'job', sourceJobId: approved })]);

    const trusted = await runJob(a, 'HOPPER_MEMORY fix: Close the cursor.');
    expect((await entriesOf(a, trusted))[0]).not.toHaveProperty('jobIdentity');
  });

  it('a culprit reverted retracts every entry its job learned, promoted ones too; a fix issue filed does as well', async () => {
    const { a } = await start({ approval: false });
    const reverted = await runJob(a, 'HOPPER_MEMORY convention: Run the gates first.');
    keepGrades(a.user().store, new Date());
    expect((await entriesOf(a, reverted))[0]).toMatchObject({ state: 'approved', trust: 'reviewed' });

    culprit(a, reverted, 7, 'reverted');
    keepGrades(a.user().store, new Date());
    const [gone] = await entriesOf(a, reverted);
    expect(gone).toMatchObject({ state: 'retracted', retraction: { jobId: reverted, by: 'landing batch culprit', reason: 'its pull request was a landing batch\'s culprit' } });
    expect((await a.events('types=repo_memory.retracted')).map((e) => e.data)).toEqual([
      { job: reverted, entries: [gone!.id], repos: ['acme/app'], by: 'landing batch culprit', reason: 'its pull request was a landing batch\'s culprit' },
    ]);

    const fixed = await runJob(a, 'HOPPER_MEMORY fix: Close the cursor.');
    culprit(a, fixed, 8, 'fix issue');
    keepGrades(a.user().store, new Date());
    expect((await entriesOf(a, fixed))[0]).toMatchObject({ state: 'retracted' });
    expect(await a.events('types=repo_memory.retracted')).toHaveLength(2);
  });

  it('with retractOnCulprit off, a culprit changes no entry', async () => {
    const { a } = await start({ approval: false, retractOnCulprit: false });
    const jobId = await runJob(a, 'HOPPER_MEMORY convention: Run the gates first.');
    culprit(a, jobId, 7, 'reverted');
    keepGrades(a.user().store, new Date());
    expect((await entriesOf(a, jobId))[0]).toMatchObject({ state: 'proposed' });
    expect(await a.events('types=repo_memory.retracted')).toEqual([]);
  });

  it('with promoteCorroborations 2, the introspection promotes a staged entry two later jobs learned again; untrusted jobs count for none', async () => {
    const { a } = await start({ approval: false, promoteCorroborations: 2 });
    const line = 'HOPPER_MEMORY convention: Run the gates first.';
    const first = await runJob(a, line);
    await runJob(a, line);
    await runJob(a, line, { origin: 'approved' });
    expect((await entriesOf(a, first))[0]).toMatchObject({ state: 'proposed' });
    expect(await a.events('types=repo_memory.promoted')).toEqual([]);

    await runJob(a, line);
    const [entry] = await entriesOf(a, first);
    expect(entry).toMatchObject({ state: 'approved', trust: 'reviewed', by: 'introspection', promotion: { by: 'introspection', jobs: 2 } });
    expect((await a.events('types=repo_memory.promoted')).map((e) => e.data)).toEqual([{ job: first, entries: [entry!.id], repos: ['acme/app'], by: 'introspection', jobs: 2 }]);
  });

  it('with promoteCorroborations 0 (the default), the introspection promotes nothing', async () => {
    const { a } = await start({ approval: false });
    const line = 'HOPPER_MEMORY convention: Run the gates first.';
    const first = await runJob(a, line);
    for (let i = 0; i < 3; i++) await runJob(a, line);
    expect((await entriesOf(a, first))[0]).toMatchObject({ state: 'proposed', confidence: 0.8 });
    expect(await a.events('types=repo_memory.promoted')).toEqual([]);
  });
});
