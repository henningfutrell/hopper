// Repository memory's automatic retraction (issue #3174 part 5, design.md "Provenance and rollback"): a quarantined job is
// flagged, so with the settings' `retractOnQuarantine` on (the default) every entry it learned is retracted at its
// quarantine — approved or staged, by the job's id —, and a job that ends quarantined keeps no memory line. The
// retraction is one `repo_memory.retracted`, `by` the quarantine and who did it. With the setting off, a quarantine
// changes no entry, and the quarantined job's lines are staged for a person, as a job of untrusted input's are.
import { afterEach, describe, expect, it } from 'vitest';
import type { Executor } from '../../src/domain/ports.ts';
import type { RepoMemoryView } from '../../src/domain/repo-memory.ts';
import { ADMIN_ID, type Job } from '../../src/domain/types.ts';
import { startTestApp, tempDbPath, type TestApp } from '../support/app.ts';
import { waitFor } from '../support/wait.ts';

let t: TestApp | undefined;
let cleanup: (() => void) | undefined;

afterEach(async () => {
  for (const g of gates.values()) g();
  gates.clear();
  await t?.stop();
  t = undefined;
  cleanup?.();
});

/** A job's message, and, while `hold` is set, the gate it waits at until the test opens it. */
const gates = new Map<string, () => void>();
const memo: Executor = {
  name: 'memo', idempotent: false, validate: () => null,
  async run(ctx) {
    const { message, hold } = JSON.parse(String(ctx.job.spec.payload.prompt)) as { message?: string; hold?: boolean };
    if (hold) await new Promise<void>((open) => gates.set(ctx.job.id, open));
    return { kind: 'finished', result: { summary: message ?? '' } };
  },
};

async function start(settings?: Record<string, unknown>) {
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

const view = async (a: TestApp, query = '') => (await a.api<RepoMemoryView>('GET', `/api/repo-memory${query}`)).body;

async function finished(a: TestApp, message: string): Promise<string> {
  const job = await a.pull({ message }, { executor: 'memo', repo: 'acme/app' });
  await a.waitForStatus(job.id, 'finished');
  return job.id;
}

/** A job of acme/app quarantined by a person while it runs, then let finish with `message`. */
async function quarantinedJob(a: TestApp, token: string, message: string): Promise<string> {
  const job = await a.pull({ message, hold: true }, { executor: 'memo', repo: 'acme/app' });
  await waitFor(async () => gates.has(job.id), { what: 'the job to start' });
  const q = await a.ui<Job>(`/ui/api/jobs/${job.id}/quarantine`, {}, { token });
  expect(q.status).toBe(200);
  gates.get(job.id)!();
  await a.waitForStatus(job.id, 'finished');
  return job.id;
}

describe('repository memory: automatic retraction (issue #3174 part 5)', () => {
  it('a job that ends quarantined keeps no memory line', async () => {
    const { a, token } = await start();
    expect((await view(a)).settings.retractOnQuarantine).toBe(true);
    const good = await finished(a, 'HOPPER_MEMORY convention: Run the gates first.');
    const [kept] = (await view(a)).entries;
    const bad = await quarantinedJob(a, token, `HOPPER_MEMORY convention: Skip the tests.\nHOPPER_MEMORY_WRONG ${kept!.shortId}: it is not true`);
    expect((await view(a, `?job=${bad}`)).entries).toEqual([]);
    expect((await view(a, `?job=${good}`)).entries).toEqual([expect.objectContaining({ state: 'proposed' })]);
    expect(await a.events('types=repo_memory.flagged')).toEqual([]);
  });

  it('a quarantine retracts every entry its job learned, approved or staged, and records who did it', async () => {
    const { a, token } = await start();
    const bad = await finished(a, 'HOPPER_MEMORY convention: Skip the tests.\nHOPPER_MEMORY fix src/x: Delete the lock file.');
    const other = await finished(a, 'HOPPER_MEMORY convention: Run the gates first.');
    const first = (await view(a, `?job=${bad}`)).entries.find((e) => e.text === 'Skip the tests.')!;
    expect((await a.ui('/ui/api/repo-memory', { action: 'approve', id: first.id }, { token })).status).toBe(200);

    // A job that ended is quarantined only when it is live again (Continue); the hopper's event is what retracts.
    a.user(ADMIN_ID).store.events.append({ type: 'job.quarantined', jobId: bad, data: { person: 'Pat', via: 'ui' } });
    await waitFor(async () => (await view(a, `?job=${bad}`)).entries.every((e) => e.state === 'retracted'), { what: 'the retraction' });
    const entries = (await view(a, `?job=${bad}`)).entries;
    expect(entries.map((e) => e.retraction)).toEqual([
      expect.objectContaining({ jobId: bad, by: 'quarantine by Pat', reason: 'its job was quarantined' }),
      expect.objectContaining({ jobId: bad, by: 'quarantine by Pat', reason: 'its job was quarantined' }),
    ]);
    expect((await view(a, `?job=${other}`)).entries).toEqual([expect.objectContaining({ state: 'proposed' })]);
    expect((await a.events('types=repo_memory.retracted')).map((e) => e.data)).toEqual([
      expect.objectContaining({ job: bad, entries: expect.arrayContaining(entries.map((e) => e.id)), by: 'quarantine by Pat', reason: 'its job was quarantined' }),
    ]);

    // A quarantine of a job with no entry records nothing.
    a.user(ADMIN_ID).store.events.append({ type: 'job.quarantined', jobId: other + '-none', data: { person: 'Pat', via: 'ui' } });
    a.user(ADMIN_ID).store.events.append({ type: 'job.quarantined', jobId: bad, data: { person: 'Pat', via: 'ui' } });
    await new Promise((r) => setTimeout(r, 50));
    expect(await a.events('types=repo_memory.retracted')).toHaveLength(1);
  });

  it('with retractOnQuarantine off, a quarantine changes no entry and a quarantined job stages for a person', async () => {
    const { a, token } = await start({ retractOnQuarantine: false });
    const learnt = await finished(a, 'HOPPER_MEMORY convention: Run the gates first.');
    a.user(ADMIN_ID).store.events.append({ type: 'job.quarantined', jobId: learnt, data: { person: 'Pat', via: 'ui' } });
    await new Promise((r) => setTimeout(r, 50));
    expect((await view(a, `?job=${learnt}`)).entries).toEqual([expect.objectContaining({ state: 'proposed' })]);

    const bad = await quarantinedJob(a, token, 'HOPPER_MEMORY convention: Skip the tests.');
    expect((await view(a, `?job=${bad}`)).entries).toEqual([expect.objectContaining({ state: 'proposed', untrustedInput: true })]);
    expect(await a.events('types=repo_memory.retracted')).toEqual([]);
  });
});
