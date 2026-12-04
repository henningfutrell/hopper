// Issue #3174 part 7, through the real composition root and the real HTTP server, against a fake remote memory store on
// loopback: a memory backend kept outside the hopper. The built-in `http` backend keeps the memory entries in the remote
// store; its key, the memory backend key, is the hopper's own secret — set by an admin on Repository memory, the API or the
// operator CLI, checked once against the store, and kept in the vault's system scope: sealed, never answered back, never in
// an event —. The call sites (learning, the offer, the views) do not change.
//
// Feature: a memory backend kept outside the hopper
//   Scenario: with the http backend and its key, a person's entry and a job's staged entry are kept in the remote store, and offered from it
//   Scenario: with no key, the database stands in and Plugins says why; the key set applies without a restart
//   Scenario: a key the store refuses is not kept, and the error masks it
//   Scenario: remove deletes it; a second remove is a 404; an operator cannot set it
//   Scenario: the operator CLI sets the key from stdin, shows it and removes it
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { runCli, type CliIo } from '../../src/cli.ts';
import type { Executor } from '../../src/domain/ports.ts';
import type { MemoryBackendKeyView, RepoMemoryView } from '../../src/domain/repo-memory.ts';
import type { PluginsReport } from '../../src/domain/types.ts';
import { openDb } from '../../src/store/db.ts';
import { createFakeAuthorizationServer } from '../support/fake-authorization-server.ts';
import { databaseUrlFor, ownerSchemaUrlFor } from '../support/database.ts';
import { startTestApp, tempDbPath, type TestApp } from '../support/app.ts';
import { waitFor } from '../support/wait.ts';
import { KEY } from '../support/webhooks.ts';
import { startFakeMemoryStore, type FakeMemoryStore } from '../plugins/fake-memory-store.ts';

const GOOD = 'memory-store-key-good-0123456789-wxyz';
const BAD = 'memory-store-key-bad-0123456789-nope';

let t: TestApp | undefined;
let store: FakeMemoryStore | undefined;
const cleanups: (() => void)[] = [];
let logged: string[] = [];

beforeEach(() => {
  logged = [];
  for (const level of ['log', 'info', 'warn', 'error', 'debug'] as const) {
    vi.spyOn(console, level).mockImplementation((...args: unknown[]) => { logged.push(args.map(String).join(' ')); });
  }
});

afterEach(async () => {
  await t?.stop();
  t = undefined;
  await store?.close();
  store = undefined;
  for (const c of cleanups.splice(0)) c();
  vi.restoreAllMocks();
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

async function boot(): Promise<{ a: TestApp; session: string; store: FakeMemoryStore }> {
  seen.length = 0;
  store = await startFakeMemoryStore(GOOD);
  const db = tempDbPath();
  cleanups.push(db.cleanup);
  t = await startTestApp({
    dbPath: db.dbPath, seams: { executors: [memo], authorizationServer: createFakeAuthorizationServer() }, secrets: { HOPPER_MASTER_KEY: KEY },
    plugins: { memoryBackend: { name: 'remote', plugin: 'http', options: { url: store.url, intervalSeconds: 5 } } },
  });
  return { a: t, session: await t.login(), store };
}

type Answer = MemoryBackendKeyView & { error?: string };
const setKey = (a: TestApp, token: string, value: string) => a.ui<Answer>('/ui/api/memory-backend-key', { action: 'set', value }, { token });
const removeKey = (a: TestApp, token: string) => a.ui<Answer>('/ui/api/memory-backend-key', { action: 'remove' }, { token });
const keyView = async (a: TestApp): Promise<MemoryBackendKeyView> => (await a.api<MemoryBackendKeyView>('GET', '/api/memory-backend-key')).body;
const report = async (a: TestApp) => (await a.api<PluginsReport>('GET', '/api/plugins')).body;
const memory = async (a: TestApp, query = '') => (await a.api<RepoMemoryView>('GET', `/api/repo-memory${query}`)).body;

async function runJob(a: TestApp, repo: string, message = 'Done.'): Promise<{ told: string; jobId: string }> {
  const before = seen.length;
  const job = await a.pull({ message }, { executor: 'memo', repo });
  await waitFor(async () => seen.length > before, { what: 'the job to start' });
  await a.waitForStatus(job.id, 'finished');
  const rules = seen.at(-1) ?? '';
  const at = rules.indexOf('[hopper repository memory]');
  return { told: at < 0 ? '' : rules.slice(at), jobId: job.id };
}

/** Nothing the hopper answered, logged, appended or stored in clear carries `value`. */
async function nowhere(a: TestApp, value: string): Promise<void> {
  for (const path of ['/api/memory-backend-key', '/api/plugins', '/api/vault', '/api/events?limit=1000']) expect(JSON.stringify((await a.api('GET', path)).body)).not.toContain(value);
  expect(JSON.stringify(a.user().store.events.since(0, 100_000))).not.toContain(value);
  const db = openDb(ownerSchemaUrlFor(a.dbPath));
  try { expect(JSON.stringify(db.all('SELECT * FROM vault_secrets'))).not.toContain(value); } finally { db.close(); }
  expect(logged.join('\n')).not.toContain(value);
}

describe('a memory backend kept outside the hopper (issue #3174 part 7)', () => {
  it('with the http backend and its key, a person\'s entry and a job\'s staged entry are kept in the remote store, and offered from it', async () => {
    const { a, session, store } = await boot();
    expect((await setKey(a, session, GOOD)).status).toBe(200);
    // A call answered by the remote store's copy clears the stand-in.
    await waitFor(async () => { await memory(a); return (await report(a)).memoryBackend.fallback === false; }, { what: 'the remote store to be read', timeoutMs: 15_000 });
    expect((await a.ui('/ui/api/repo-memory', { action: 'add', repo: 'acme/app', kind: 'convention', text: 'Run the gates first.' }, { token: session })).status).toBe(200);
    await waitFor(async () => [...store.entries.values()].some((e) => e.text === 'Run the gates first.'), { what: 'the entry to reach the remote store' });
    expect(a.user().store.memoryDatabase.list()).toEqual([]);
    expect((await runJob(a, 'acme/app')).told).toContain('Run the gates first.');
    expect((await runJob(a, 'acme/other')).told).not.toContain('Run the gates first.');

    const learnt = await runJob(a, 'acme/app', 'HOPPER_MEMORY fix: Close the cursor.');
    await waitFor(async () => [...store.entries.values()].some((e) => e.text === 'Close the cursor.' && e.state === 'proposed' && e.sourceJobId === learnt.jobId), { what: 'the staged entry to reach the remote store' });
    expect((await report(a)).memoryBackend).toMatchObject({ instance: { name: 'remote', plugin: 'http' }, active: 'http', fallback: false });
    expect(store.seen.every((s) => s.authorization === `Bearer ${GOOD}`)).toBe(true);
    await nowhere(a, GOOD);
  });

  it('with no key, the database stands in and Plugins says why; the key set applies without a restart', async () => {
    const { a, session, store } = await boot();
    expect(await keyView(a)).toEqual({ set: false });
    await a.ui('/ui/api/repo-memory', { action: 'add', repo: 'acme/app', kind: 'convention', text: 'Kept in the database.' }, { token: session });
    expect(a.user().store.memoryDatabase.list().map((e) => e.text)).toEqual(['Kept in the database.']);
    expect((await report(a)).memoryBackend).toMatchObject({ active: 'http', fallback: true, reason: expect.stringContaining('memory backend key') });
    store.entries.set('remote-1', { id: 'remote-1', repo: 'acme/app', kind: 'fix', text: 'Kept in the remote store.', state: 'approved', confidence: 1, createdAt: '2026-12-03T10:00:00.000Z', updatedAt: '2026-12-03T10:00:00.000Z', by: 'a person', trust: 'person' });
    expect((await setKey(a, session, GOOD)).status).toBe(200);
    await waitFor(async () => (await memory(a, '?repo=acme/app')).entries.some((e) => e.text === 'Kept in the remote store.'), { what: 'the remote store to be read', timeoutMs: 15_000 });
    expect((await runJob(a, 'acme/app')).told).toContain('Kept in the remote store.');
  });

  it('a key the store refuses is not kept, and the error masks it', async () => {
    const { a, session } = await boot();
    const r = await setKey(a, session, BAD);
    expect(r.status).toBe(400);
    expect(r.body.error).toMatch(/the key was not saved: the check against the memory store failed: .*401/);
    expect(r.body.error).not.toContain(BAD);
    expect(await keyView(a)).toEqual({ set: false });
    expect((await setKey(a, session, '   ')).status).toBe(400);
    await nowhere(a, BAD);
  });

  it('remove deletes it; a second remove is a 404; an operator cannot set it', async () => {
    const { a, session } = await boot();
    expect((await setKey(a, await sessionAs(a, 'operator'), GOOD)).status).toBe(403);
    const set = await setKey(a, session, GOOD);
    expect(set.body).toEqual({ set: true, last4: 'wxyz', setAt: expect.any(String), setBy: expect.any(String) });
    const events = (await a.events('types=vault.secret_set&limit=100')).map((e) => e.data);
    expect(events).toContainEqual(expect.objectContaining({ name: 'system/memory-backend-key' }));
    const r = await removeKey(a, session);
    expect(r.status).toBe(200);
    expect(r.body).toEqual({ set: false });
    expect((await removeKey(a, session)).status).toBe(404);
  });

  it('the operator CLI sets the key from stdin, shows it and removes it', async () => {
    const { a } = await boot();
    const set = await hopper(a, ['memory', 'backend-key', 'set'], `${GOOD}\n`);
    expect(set.code).toBe(0);
    expect(JSON.parse(set.out)).toMatchObject({ set: true, last4: 'wxyz' });
    expect(JSON.parse((await hopper(a, ['memory', 'backend-key'])).out)).toMatchObject({ set: true, last4: 'wxyz' });
    expect((await hopper(a, ['memory', 'backend-key', 'set', GOOD])).err).toMatch(/stdin/);
    expect(JSON.parse((await hopper(a, ['memory', 'backend-key', 'remove'])).out)).toEqual({ set: false });
    await nowhere(a, GOOD);
  });
});

/** A session of the admin user with `role`, minted as the operator CLI mints one. */
async function sessionAs(a: TestApp, role: 'viewer' | 'operator'): Promise<string> {
  const { createUiSessions } = await import('../../src/http/ui/sessions.ts');
  const { loadSignInConfig } = await import('../../src/auth/index.ts');
  const instance = a.app.instance;
  const sessions = createUiSessions({
    repo: instance.uiSessions, clock: { now: () => new Date() },
    signIn: { config: () => loadSignInConfig(instance.signInConfig.read()), checkGateway: async () => ({ ok: false as const, status: 403 as const, error: 'none' }) },
  });
  return sessions.create({ role, identity: { realm: 'cli', subject: role, name: role, groups: [] }, userId: 'admin', lastsMs: 60_000 }).token;
}

async function hopper(a: TestApp, argv: string[], stdin = '') {
  const out: string[] = [];
  const err: string[] = [];
  const io: CliIo = { env: { HOPPER_DATABASE_URL: databaseUrlFor(a.dbPath) }, stdin: () => stdin, out: (x) => out.push(x), err: (x) => err.push(x) };
  const code = await runCli([...argv, '--url', a.url], io);
  return { code, out: out.join(''), err: err.join('') };
}
