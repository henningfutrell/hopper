// Memory layers (issue #3174 part 4, design.md "Memory layers"): with no setting, a convention a job learned is still
// offered to the later jobs of its repository only; a layer an admin turns on is learned and offered, a fact only when
// confident enough; a preference is a person's; a repository's own setting turns a layer off for it alone.
import { afterEach, describe, expect, it } from 'vitest';
import type { Executor } from '../../src/domain/ports.ts';
import type { MemoryEntry, RepoMemoryView } from '../../src/domain/repo-memory.ts';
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

async function runJob(a: TestApp, repo: string, message = 'Done.'): Promise<{ told: string; jobId: string }> {
  const before = seen.length;
  const job = await a.pull({ message }, { executor: 'memo', repo });
  await waitFor(async () => seen.length > before, { what: 'the job to start' });
  await a.waitForStatus(job.id, 'finished');
  const rules = seen.at(-1) ?? '';
  const at = rules.indexOf('[hopper repository memory]');
  return { told: at < 0 ? '' : rules.slice(at), jobId: job.id };
}

const view = async (a: TestApp, query = '') => (await a.api<RepoMemoryView>('GET', `/api/repo-memory${query}`)).body;
const act = async (a: TestApp, token: string, body: Record<string, unknown>) => {
  const r = await a.ui<{ entry: MemoryEntry }>('/ui/api/repo-memory', body, { token });
  expect(r.status).toBe(200);
  return r.body.entry;
};

describe('repository memory: layers (issue #3174 part 4)', () => {
  it('with no setting, a convention is still offered to the jobs of its repository only, and a line of a layer that is off is not kept', async () => {
    const { a, token } = await start();
    await runJob(a, 'acme/app', 'HOPPER_MEMORY convention: Run the gates first.\nHOPPER_MEMORY fact: The store is Postgres.');
    const { entries } = await view(a, '?repo=acme/app');
    expect(entries.map((e) => e.kind)).toEqual(['convention']);
    await act(a, token, { action: 'approve', id: entries[0]!.id });
    expect((await runJob(a, 'acme/app')).told).toContain('Run the gates first.');
    expect((await runJob(a, 'acme/other')).told).not.toContain('Run the gates first.');
    expect((await runJob(a, 'acme/app')).told).not.toContain('HOPPER_MEMORY fact:');
  });

  it('a layer turned on is learned and offered; a fact only when confident enough; a job\'s preference is never kept', async () => {
    const { a, token } = await start({ layers: { facts: { on: true }, preferences: { on: true } } });
    const learnt = await runJob(a, 'acme/app', 'HOPPER_MEMORY fact: The store is Postgres.\nHOPPER_MEMORY preference: Write short commits.');
    const { entries } = await view(a, '?repo=acme/app');
    expect(entries).toHaveLength(1);
    expect(entries[0]).toMatchObject({ kind: 'fact', state: 'proposed', confidence: 0.5, sourceJobId: learnt.jobId });
    await act(a, token, { action: 'approve', id: entries[0]!.id });
    const told = (await runJob(a, 'acme/app')).told;
    expect(told).not.toContain('The store is Postgres.');
    expect(told).toContain('HOPPER_MEMORY fact:');

    await act(a, token, { action: 'add', repo: 'acme/app', kind: 'fact', text: 'Each user has a schema.' });
    await act(a, token, { action: 'add', repo: 'acme/app', kind: 'preference', text: 'Write short commits.' });
    const later = (await runJob(a, 'acme/app')).told;
    expect(later).toContain('Each user has a schema.');
    expect(later).toContain('Write short commits.');
  });

  it('a repository\'s own setting turns a layer off for it alone', async () => {
    const { a, token } = await start({ layers: { episodes: { on: true } }, repos: { 'acme/*': { layers: { episodes: false } } } });
    await act(a, token, { action: 'add', repo: 'acme/app', kind: 'episode', text: 'The last release took two days.' });
    await act(a, token, { action: 'add', repo: 'zed/app', kind: 'episode', text: 'The last release took one day.' });
    expect((await runJob(a, 'acme/app')).told).not.toContain('The last release');
    expect((await runJob(a, 'zed/app')).told).toContain('The last release took one day.');
    expect((await view(a)).settings.layers).toEqual({ episodes: { on: true } });
  });
});
