// Repository memory's backend port (issue #3174 part 3, design.md "The memory backend"): the memory entries are kept
// through the one `memory-backend` plugin the plugins config names, selected in the UI like the queue sorter. With none
// named the built-in `database` keeps them, as before. Learning, offering, approval and the views read and write through
// the selected backend with no change at their call sites, and a selection applies without a restart. A backend that
// cannot run, or throws, is stood in for by the database, and Plugins says why.
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { Executor } from '../../src/domain/ports.ts';
import type { MemoryEntry, RepoMemoryView } from '../../src/domain/repo-memory.ts';
import type { PluginsReport } from '../../src/domain/types.ts';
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

/** A memory backend of a test's own: it keeps the entries in its module, nowhere else. `broken`: every call throws. */
const backendPlugin = (id: string, broken = false) => `
const kept = new Map();
const fail = ${broken} ? () => { throw new Error('the remote store is down'); } : undefined;
export default {
  id: '${id}', role: 'memory-backend', describe: 'Keeps memory entries in this process',
  async detect() { return { status: 'available' }; },
  create() {
    return {
      list: (repo) => (fail ? fail() : [...kept.values()].filter((e) => repo === undefined || e.repo === repo).map((e) => structuredClone(e))),
      get: (id) => (fail ? fail() : kept.has(id) ? structuredClone(kept.get(id)) : undefined),
      put: (e) => { if (fail) fail(); kept.set(e.id, structuredClone(e)); },
      remove: (id) => (fail ? fail() : kept.delete(id)),
    };
  },
};
`;

async function start() {
  seen.length = 0;
  const db = tempDbPath();
  cleanup = db.cleanup;
  const plugins = join(dirname(db.dbPath), 'plugins');
  for (const [id, broken] of [['kept-in-process', false], ['always-down', true]] as const) {
    mkdirSync(join(plugins, id), { recursive: true, mode: 0o700 });
    writeFileSync(join(plugins, id, 'index.js'), backendPlugin(id, broken));
  }
  t = await startTestApp({ dbPath: db.dbPath, seams: { executors: [memo] } });
  return { a: t, token: await t.login() };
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
const report = async (a: TestApp) => (await a.api<PluginsReport>('GET', '/api/plugins')).body;
async function select(a: TestApp, token: string, plugin: string): Promise<PluginsReport> {
  const r = await a.ui<PluginsReport>('/ui/api/plugins', { action: 'select', role: 'memory-backend', plugin, version: (await report(a)).config.version }, { token });
  expect(r.status).toBe(200);
  return r.body;
}

describe('repository memory: the memory backend (issue #3174 part 3)', () => {
  it('with no backend named, the built-in database keeps the entries: a convention is offered in its repository only', async () => {
    const { a, token } = await start();
    const r = await report(a);
    expect(r.memoryBackend).toEqual({ instance: { name: 'database', plugin: 'database' }, detection: { status: 'available' }, active: 'database', fallback: false });
    expect(r.plugins.filter((p) => p.role === 'memory-backend').map((p) => [p.id, p.builtin])).toEqual([['database', true], ['http', true], ['always-down', false], ['kept-in-process', false]]);
    expect(r.instances).toContainEqual({ role: 'memory-backend', instance: { name: 'database', plugin: 'database' } });
    expect(a.user().store.config.read('plugins')).not.toHaveProperty('memoryBackend');

    await a.ui('/ui/api/repo-memory', { action: 'add', repo: 'acme/app', kind: 'convention', text: 'Run the gates first.' }, { token });
    expect((await runJob(a, 'acme/app')).told).toContain('Run the gates first.');
    expect((await runJob(a, 'acme/other')).told).not.toContain('Run the gates first.');
    expect(a.user().store.memoryDatabase.list('acme/app').map((e) => e.text)).toEqual(['Run the gates first.']);
  });

  it('a second backend selected in the UI keeps every entry from then on, without a restart; the database keeps its own', async () => {
    const { a, token } = await start();
    await a.ui('/ui/api/repo-memory', { action: 'add', repo: 'acme/app', kind: 'convention', text: 'Kept in the database.' }, { token });

    const selected = await select(a, token, 'kept-in-process');
    expect(selected.memoryBackend).toMatchObject({ instance: { name: 'kept-in-process', plugin: 'kept-in-process' }, active: 'kept-in-process', fallback: false });
    expect((await view(a, '?repo=acme/app')).entries).toEqual([]);
    expect((await runJob(a, 'acme/app')).told).not.toContain('Kept in the database.');

    const learnt = await runJob(a, 'acme/app', 'HOPPER_MEMORY convention: Kept in the backend.');
    const [staged] = (await view(a, `?job=${learnt.jobId}`)).entries;
    expect(staged).toMatchObject({ text: 'Kept in the backend.', state: 'proposed', sourceJobId: learnt.jobId });
    expect(a.user().store.memoryDatabase.list().map((e) => e.text)).toEqual(['Kept in the database.']);
    const approved = await a.ui<{ entry: MemoryEntry }>('/ui/api/repo-memory', { action: 'approve', id: staged!.id }, { token });
    expect(approved.body.entry).toMatchObject({ state: 'approved' });
    expect((await runJob(a, 'acme/app')).told).toContain('Kept in the backend.');

    await select(a, token, 'database');
    expect((await view(a, '?repo=acme/app')).entries.map((e) => e.text)).toEqual(['Kept in the database.']);
    expect((await runJob(a, 'acme/app')).told).toContain('Kept in the database.');
  });

  it('a backend that throws is stood in for by the database, call by call, and Plugins says why', async () => {
    const { a, token } = await start();
    await a.ui('/ui/api/repo-memory', { action: 'add', repo: 'acme/app', kind: 'fix', text: 'Close the cursor.' }, { token });
    await select(a, token, 'always-down');
    expect((await view(a, '?repo=acme/app')).entries.map((e) => e.text)).toEqual(['Close the cursor.']);
    expect((await runJob(a, 'acme/app')).told).toContain('Close the cursor.');
    expect((await report(a)).memoryBackend).toMatchObject({
      instance: { name: 'always-down', plugin: 'always-down' }, active: 'always-down', fallback: true,
      reason: expect.stringContaining('the remote store is down'),
    });
  });
});
