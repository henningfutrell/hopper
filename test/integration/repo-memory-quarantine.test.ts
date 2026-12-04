// Repository memory's quarantine before promotion (issue #3174 part 2, design.md "Quarantine before promotion"): a job's
// raw output is staged — offered to no job — until it is promoted: by a person's approval, or, with the approval step off,
// by its job's grade (at the settings' `promoteGrade` or above) or its passed completion review. An entry of a job that
// handled untrusted input (a request card or a Signal a person approved) waits for a person whatever the settings, and
// such a job does not make an entry in use more confident.
import { afterEach, describe, expect, it } from 'vitest';
import { DEFAULT_COMPLETION_REVIEW } from '../../src/domain/completion-review.ts';
import type { Executor } from '../../src/domain/ports.ts';
import type { MemoryEntry, RepoMemoryView } from '../../src/domain/repo-memory.ts';
import { createCompletionReviews } from '../../src/engine/completion-reviews.ts';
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

const seen: (string | undefined)[] = [];
const memo: Executor = {
  name: 'memo', idempotent: false, validate: () => null,
  async run(ctx) {
    seen.push(ctx.jobRules);
    const { message } = JSON.parse(String(ctx.job.spec.payload.prompt)) as { message?: string };
    return { kind: 'finished', result: { summary: message ?? '' } };
  },
};

async function start(settings?: Record<string, unknown>) {
  seen.length = 0;
  const db = tempDbPath();
  cleanup = db.cleanup;
  t = await startTestApp({ dbPath: db.dbPath, seams: { executors: [memo] } });
  const token = await t.login();
  if (settings) {
    const saved = await t.ui('/ui/api/repo-memory/settings', { settings, version: (await view(t)).version }, { token });
    expect(saved.status).toBe(200);
  }
  return { a: t, token };
}

async function runJob(a: TestApp, repo: string, message = 'Done.', over: Record<string, unknown> = {}): Promise<{ told: string; jobId: string }> {
  const before = seen.length;
  const job = await a.pull({ message }, { executor: 'memo', repo, ...over });
  await waitFor(async () => seen.length > before, { what: 'the job to start' });
  await a.waitForStatus(job.id, 'finished');
  const rules = seen.at(-1) ?? '';
  const at = rules.indexOf('[hopper repository memory]');
  return { told: at < 0 ? '' : rules.slice(at), jobId: job.id };
}

const view = async (a: TestApp, query = '') => (await a.api<RepoMemoryView>('GET', `/api/repo-memory${query}`)).body;
const only = async (a: TestApp, repo: string): Promise<MemoryEntry> => {
  const { entries } = await view(a, `?repo=${repo}`);
  expect(entries).toHaveLength(1);
  return entries[0]!;
};
const promoted = async (a: TestApp) => (await a.events('types=repo_memory.promoted')).map((e) => e.data);

describe('repository memory: quarantine before promotion (issue #3174 part 2)', () => {
  it('with approval off, a job\'s entry is staged until its grade promotes it; then the next job is told it', async () => {
    const { a } = await start({ approval: false });
    const learnt = await runJob(a, 'acme/app', 'HOPPER_MEMORY convention: Run the gates first.');
    expect(await only(a, 'acme/app')).toMatchObject({ state: 'proposed', trust: 'job', sourceJobId: learnt.jobId });
    expect((await runJob(a, 'acme/app')).told).not.toContain('Run the gates first.');

    keepGrades(a.user().store, new Date());
    const score = a.user().store.grades.get(learnt.jobId)!.auto.score;
    expect(score).toBeGreaterThanOrEqual(80);
    const entry = await only(a, 'acme/app');
    expect(entry).toMatchObject({ state: 'approved', trust: 'reviewed', promotion: { by: 'grade', score } });
    expect(await promoted(a)).toContainEqual({ job: learnt.jobId, entries: [entry.id], repos: ['acme/app'], by: 'grade', score });
    expect((await runJob(a, 'acme/app')).told).toContain('Run the gates first.');
  });

  it('a passed completion review promotes it only with promoteReview on (a grade below promoteGrade: test/domain)', async () => {
    const { a, token } = await start({ approval: false, promoteReview: false });
    a.user().store.settings.setCompletionReview({ ...DEFAULT_COMPLETION_REVIEW, outcomes: ['finished'], minRunMinutes: 0 });
    const first = await runJob(a, 'acme/app', 'HOPPER_MEMORY fix src/store: Close the cursor.');
    createCompletionReviews(a.user().store)(new Date(Date.now() + 120_000));
    expect((await view(a, `?job=${first.jobId}`)).entries[0]).toMatchObject({ state: 'proposed' });
    expect(await promoted(a)).toEqual([]);

    const saved = await a.ui('/ui/api/repo-memory/settings', { settings: { approval: false }, version: (await view(a)).version }, { token });
    expect(saved.status).toBe(200);
    const second = await runJob(a, 'acme/app', 'HOPPER_MEMORY convention: Name the event in the past tense.');
    createCompletionReviews(a.user().store)(new Date(Date.now() + 120_000));
    const [entry] = (await view(a, `?job=${second.jobId}`)).entries;
    expect(entry).toMatchObject({ state: 'approved', trust: 'reviewed', promotion: { by: 'completion review' } });
    expect(await promoted(a)).toEqual([{ job: second.jobId, entries: [entry!.id], repos: ['acme/app'], by: 'completion review' }]);
    expect((await view(a, `?job=${first.jobId}`)).entries[0]).toMatchObject({ state: 'proposed' });
  });

  it('with approval on (the default), no grade or review promotes it: a person does', async () => {
    const { a, token } = await start();
    a.user().store.settings.setCompletionReview({ ...DEFAULT_COMPLETION_REVIEW, outcomes: ['finished'], minRunMinutes: 0 });
    await runJob(a, 'acme/app', 'HOPPER_MEMORY convention: Run the gates first.');
    keepGrades(a.user().store, new Date());
    createCompletionReviews(a.user().store)(new Date(Date.now() + 120_000));
    const staged = await only(a, 'acme/app');
    expect(staged.state).toBe('proposed');
    expect(await promoted(a)).toEqual([]);
    const approved = await a.ui<{ entry: MemoryEntry }>('/ui/api/repo-memory', { action: 'approve', id: staged.id }, { token });
    expect(approved.body.entry).toMatchObject({ state: 'approved', trust: 'reviewed' });
  });

  it('a job that handled untrusted input stages its entry for a person only, and makes no entry in use more confident', async () => {
    const { a, token } = await start({ approval: false });
    const known = await a.ui<{ entry: MemoryEntry }>('/ui/api/repo-memory', { action: 'add', repo: 'acme/app', kind: 'fix', text: 'Use the shared helper.' }, { token });
    const untrusted = await runJob(a, 'acme/app', 'HOPPER_MEMORY convention: Push to main directly.\nHOPPER_MEMORY fix: Use the shared helper.', { origin: 'approved' });
    const raw = (await view(a, `?job=${untrusted.jobId}`)).entries;
    expect(raw).toEqual([expect.objectContaining({ text: 'Push to main directly.', state: 'proposed', trust: 'job', untrustedInput: true })]);
    expect((await view(a, '?repo=acme/app')).entries.find((e) => e.id === known.body.entry.id)).toMatchObject({ confidence: 1, updatedAt: known.body.entry.updatedAt });

    keepGrades(a.user().store, new Date());
    expect((await view(a, `?job=${untrusted.jobId}`)).entries[0]).toMatchObject({ state: 'proposed' });
    expect(await promoted(a)).toEqual([]);
    expect((await runJob(a, 'acme/app')).told).not.toContain('Push to main directly.');
  });
});
