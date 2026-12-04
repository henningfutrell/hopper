// Memory stores (issue #3174 part 6, design.md "Memory stores"): the stores do not cross. A repository's store is offered to
// its jobs only, an org store to the jobs of its owner's repositories, the global store to every job; a private store only
// to the readers the settings name; a conductor's store only to that conductor's turns. A job's lines are staged in its
// repository's store; only a person places an entry in a shared store.
import { afterEach, describe, expect, it } from 'vitest';
import type { Executor } from '../../src/domain/ports.ts';
import type { MemoryEntry, RepoMemoryView } from '../../src/domain/repo-memory.ts';
import type { Conductor } from '../../src/domain/conductors.ts';
import { ADMIN_ID, type Job } from '../../src/domain/types.ts';
import { learnConductorMemory, offerConductorMemory } from '../../src/conductors/memory.ts';
import { offerMemory } from '../../src/repo-memory/index.ts';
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

async function start() {
  seen.length = 0;
  const db = tempDbPath();
  cleanup = db.cleanup;
  t = await startTestApp({ dbPath: db.dbPath, seams: { executors: [memo] } });
  return { a: t, token: await t.login() };
}

async function told(a: TestApp, repo: string, message = 'Done.'): Promise<string> {
  const before = seen.length;
  const job = await a.pull({ message }, { executor: 'memo', repo });
  await waitFor(async () => seen.length > before, { what: 'the job to start' });
  await a.waitForStatus(job.id, 'finished');
  const rules = seen.at(-1) ?? '';
  const at = rules.indexOf('[hopper repository memory]');
  return at < 0 ? '' : rules.slice(at);
}

const view = async (a: TestApp, query = '') => (await a.api<RepoMemoryView>('GET', `/api/repo-memory${query}`)).body;
const act = async (a: TestApp, token: string, body: Record<string, unknown>, status = 200) => {
  const r = await a.ui<{ entry: MemoryEntry }>('/ui/api/repo-memory', body, { token });
  expect(r.status).toBe(status);
  return r.body.entry;
};
const add = (a: TestApp, token: string, store: string, text: string, status = 200) => act(a, token, { action: 'add', store, kind: 'convention', text }, status);

describe('repository memory: isolated stores (issue #3174 part 6)', () => {
  it('a repository, org and global store are offered only to the jobs they are for', async () => {
    const { a, token } = await start();
    await add(a, token, 'acme/app', 'Repo store: run the gates.');
    await add(a, token, 'org:acme', 'Org store: sign commits.');
    await add(a, token, 'global', 'Global store: write short lines.');

    const app = await told(a, 'acme/app');
    expect(app).toContain('Repo store: run the gates.');
    expect(app).toContain('Org store: sign commits.');
    expect(app).toContain('Global store: write short lines.');
    const sibling = await told(a, 'acme/other');
    expect(sibling).not.toContain('Repo store');
    expect(sibling).toContain('Org store: sign commits.');
    expect(sibling).toContain('Global store: write short lines.');
    const stranger = await told(a, 'umbrella/app');
    expect(stranger).not.toContain('Repo store');
    expect(stranger).not.toContain('Org store');
    expect(stranger).toContain('Global store: write short lines.');

    expect((await view(a, '?store=org:acme')).entries.map((e) => e.text)).toEqual(['Org store: sign commits.']);
    expect((await view(a, '?store=org:acme')).entries[0]).toMatchObject({ store: 'org:acme', trust: 'person' });
    await add(a, token, 'org:Not a store', 'x', 400);
  });

  it('a private store is offered only to the readers the settings name, and a conductor\'s store to no job', async () => {
    const { a, token } = await start();
    await add(a, token, 'private:ops-bot', 'Private store: page the on-call.');
    await add(a, token, 'conductor:c1', 'Conductor store: watch the release.');
    expect(await told(a, 'acme/app')).not.toContain('Private store');

    const saved = await a.ui('/ui/api/repo-memory/settings', { settings: { stores: { 'private:ops-bot': { readers: ['acme/app'] } } }, version: (await view(a)).version }, { token });
    expect(saved.status).toBe(200);
    const app = await told(a, 'acme/app');
    expect(app).toContain('Private store: page the on-call.');
    expect(app).not.toContain('Conductor store');
    expect(await told(a, 'acme/other')).not.toContain('Private store');

    const bad = await a.ui('/ui/api/repo-memory/settings', { settings: { stores: { 'org:acme': { readers: ['acme/app'] } } }, version: (await view(a)).version }, { token });
    expect(bad.status).toBe(400);
  });

  it('a conductor\'s turn is offered its own store and the global store, never another conductor\'s; its lines are staged in its own store', async () => {
    const { a, token } = await start();
    const store = a.user(ADMIN_ID).store;
    const conductor = (id: string, jobId: string): Conductor => ({
      id, name: `conductor ${id}`, role: 'release', goal: 'Keep the release ready.', enabled: false, heartbeatMinutes: 60, wakeGapMinutes: 5,
      wakeOn: [], wakeOnEvent: false, harness: 'scripted', createdAt: '2026-12-03T00:00:00Z', createdBy: 'test', lastTurn: { jobId, trigger: 'person', startedAt: '2026-12-03T00:00:00Z' },
    } as unknown as Conductor);
    store.conductors.keep(conductor('c1', 'turn-1'));
    store.conductors.keep(conductor('c2', 'turn-2'));
    await add(a, token, 'conductor:c1', 'Conductor one: watch the release.');
    await add(a, token, 'conductor:c2', 'Conductor two: watch the costs.');
    await add(a, token, 'global', 'Global store: write short lines.');
    await add(a, token, 'acme/app', 'Repo store: run the gates.');

    const offer = (c: Conductor) => offerConductorMemory(store, c, new Date())!.text;
    const first = offer(conductor('c1', 'turn-1'));
    expect(first).toContain('Conductor one: watch the release.');
    expect(first).toContain('Global store: write short lines.');
    expect(first).not.toContain('Conductor two');
    expect(first).not.toContain('Repo store');
    // A conductor's turn is no job of a repository: the repository memory offers it nothing.
    const turn = (id: string) => ({ id, source: { source: 'direct', labels: ['direct:query', 'hopper:conductor'] } }) as unknown as Job;
    expect(offerMemory(store, turn('turn-1'), new Date())).toBe('');

    learnConductorMemory(store, conductor('c1', 'turn-1'), turn('turn-1'), 'HOPPER_MEMORY convention: The release train leaves on Fridays.', new Date().toISOString(), () => 'learned-1');
    expect(store.memoryEntries.get('learned-1')).toMatchObject({ store: 'conductor:c1', state: 'proposed', sourceJobId: 'turn-1', trust: 'job' });
    expect(store.memoryEntries.get('learned-1')!.repo).toBeUndefined();
  });

  it('a job\'s line is staged in its repository\'s store, and a person moves it to a shared store', async () => {
    const { a, token } = await start();
    await told(a, 'acme/app', 'HOPPER_MEMORY convention: Use the shared lint config.');
    const [learned] = (await view(a, '?repo=acme/app')).entries;
    expect(learned).toMatchObject({ repo: 'acme/app', state: 'proposed' });
    expect(learned!.store).toBeUndefined();
    await act(a, token, { action: 'approve', id: learned!.id });
    expect(await told(a, 'acme/other')).not.toContain('Use the shared lint config.');

    const moved = await act(a, token, { action: 'edit', id: learned!.id, store: 'org:acme' });
    expect(moved).toMatchObject({ store: 'org:acme', trust: 'reviewed', sourceJobId: learned!.sourceJobId });
    expect(moved.repo).toBeUndefined();
    expect(await told(a, 'acme/other')).toContain('Use the shared lint config.');
    expect((await view(a, '?repo=acme/app')).entries).toEqual([]);
  });
});
