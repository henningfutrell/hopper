// Index refreshes (issue #3456 part 4, src/step-schedules/index-refresh.ts): a new landing commit starts one refresh, however
// often and by however many hoppers it is seen; a failed one is recorded and not run again by itself; the writer's secret
// only after a grant; one box step at a time. Over the real user database; git, the vault and the need box are doubles.
import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { UserStore } from '../../src/domain/ports.ts';
import type { NewEvent } from '../../src/domain/types.ts';
import type { TemplateView } from '../../src/domain/vault.ts';
import type { NeedBoxResult } from '../../src/sandbox/need-box.ts';
import { createIndexRefreshes, type IndexRefreshesOptions } from '../../src/step-schedules/index-refresh.ts';
import { scheduledRunsOf } from '../../src/step-schedules/saga.ts';
import { createStepSchedules } from '../../src/step-schedules/service.ts';
import { openUserStore } from '../../src/store/user-store.ts';
import { testDatabaseUrl } from '../support/database.ts';

const SECRET = 'writer-key-5b1e77d0';
const TEMPLATE = {
  name: 'writer', image: 'ghcr.io/example/box:graph', profiles: [], egress: [], agentCredential: 'claude-token', secrets: ['WRITER', 'claude-token'], gives: ['WRITER', 'claude-token'],
  approval: { by: 'a person' }, pending: { secrets: [], image: false, egress: [], profiles: [] },
} as unknown as TemplateView;
const GRAPH = { type: 'stdio' as const, command: 'spannercg', args: ['serve', '--mcp'], attach: true, env: { PROJECT: { value: 'p1' }, CREDS: { file: 'READER' } } };
const SAVE = { server: 'graph', repo: 'Acme/App', template: 'writer', env: { CREDS: { file: 'WRITER' } } };
const never = new AbortController().signal;

const stores: UserStore[] = [], dirs: string[] = [];
afterEach(() => {
  for (const s of stores.splice(0)) s.close();
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

function hopper(url: string, git: { tip: string; problem?: string }, o: Partial<IndexRefreshesOptions> & { result?: () => NeedBoxResult; started?: Set<string> } = {}) {
  let t = Date.parse('2026-12-22T10:00:00Z');
  const clock = { now: () => new Date(t += 1000) };
  const store = openUserStore({ url, clock, idGen: randomUUID });
  stores.push(store);
  if (Object.keys(store.settings.getMcpRegistry().servers).length === 0) store.settings.setMcpRegistry({ servers: { graph: GRAPH }, all: ['graph'], orgs: {}, repos: {}, machines: {} });
  const dir = mkdtempSync(join(tmpdir(), 'index-refresh-'));
  dirs.push(dir);
  const events: NewEvent[] = [], begun: string[] = [], tars: string[] = [], boxes: { command: string; secrets: Record<string, string> | undefined; template: string }[] = [], asked: unknown[] = [], branches: (string | undefined)[] = [];
  const started = o.started ?? new Set<string>();
  const common = {
    repo: store.stepSchedules, dir, now: () => clock.now(), record: (e: NewEvent) => { events.push(e); }, log: () => {}, ran: (run: string) => started.has(run), templates: () => [TEMPLATE],
    sagas: { begin: (run: string) => { begun.push(run); return `saga-${run}`; }, abort: () => true },
  };
  const r = createIndexRefreshes({
    ...common, settings: store.settings, tx: (run) => store.tx(run), remote: () => async () => ({ url: 'file:///none' }), landingBranch: () => 'dev',
    checkouts: {
      tip: async (_repo, _remote, branch) => { branches.push(branch); return git.problem ? { problem: git.problem } : { commit: git.tip }; },
      tar: async (_repo, _remote, commit, _dir, file) => { tars.push(commit); writeFileSync(file, 'tar'); return undefined; },
    },
    secret: async (ask) => { asked.push(ask); return { value: SECRET }; },
    run: async (box, io, run) => {
      started.add(run.step);
      boxes.push({ command: JSON.stringify(box.env), secrets: box.files?.secrets ? { ...box.files.secrets } : undefined, template: run.template });
      io.log(`using ${SECRET}\n`);
      return o.result?.() ?? { exit: 0 };
    },
    ...o,
  });
  const schedules = createStepSchedules({ ...common, userId: 'admin', files: async () => ({ problem: 'none' }) });
  const runs = scheduledRunsOf(store.stepSchedules, schedules, r);
  /** Runs each saga begun and not run yet, as the coordinator does. */
  const settle = async () => { for (const id of begun.splice(0)) await runs.execute(id, never); };
  return { r, store, events, begun, boxes, asked, tars, branches, schedules, settle, types: () => events.map((e) => e.type) };
}

describe('an index refresh runs once for each landing commit (issue #3456)', () => {
  it('runs for a new commit, not again for the same one, and records the indexed commit', async () => {
    const git = { tip: 'c1' }, h = hopper(testDatabaseUrl(), git);
    expect(h.r.save(SAVE, 'Pat')).toMatchObject({ refresh: { repo: 'acme/app', on: true, command: 'spannercg sync', waits: expect.stringContaining('no vault grant for WRITER') } });
    await h.r.tick();
    expect(h.begun).toEqual([]);
    expect(h.r.grant('graph', 'acme/app', 'Pat')).toMatchObject({ refresh: { grant: { by: 'Pat' } } });
    await h.r.tick(); await h.r.tick();
    expect(h.begun).toHaveLength(1);
    await h.settle();
    for (let i = 0; i < 3; i++) await h.r.tick();
    expect(h.begun).toEqual([]);
    expect(h.r.view()).toEqual([expect.objectContaining({ indexed: { commit: 'c1', at: expect.any(String) }, stale: false, landing: { commit: 'c1', at: expect.any(String) } })]);
    git.tip = 'c2';
    await h.r.tick();
    expect(h.r.view()[0]).toMatchObject({ stale: true, indexed: { commit: 'c1' }, lastRun: { commit: 'c2' } });
    await h.settle();
    expect(h.r.view()[0]).toMatchObject({ stale: false, indexed: { commit: 'c2' } });
    expect(h.tars).toEqual(['c1', 'c2']);
    expect(new Set(h.branches)).toEqual(new Set(['dev']));
    // The writer's secret only, masked in the kept output, and in no event.
    expect(h.boxes[0]).toMatchObject({ secrets: { WRITER: SECRET }, template: 'writer', command: expect.stringContaining('spannercg sync') });
    expect(h.asked[0]).toMatchObject({ name: 'WRITER', schedule: 'refresh:graph:acme/app', template: 'writer' });
    expect(h.r.runs('graph', 'Acme/App')!.runs.map((x) => x.log)).toEqual([expect.not.stringContaining(SECRET), expect.not.stringContaining(SECRET)]);
    expect(JSON.stringify(h.events)).not.toContain(SECRET);
    expect(h.types()).toEqual(['index_refresh.saved', 'index_refresh.granted', 'index_refresh.run_started', 'index_refresh.run_finished', 'index_refresh.run_started', 'index_refresh.run_finished']);
  });

  it('two hoppers on one database start one refresh between them', async () => {
    const url = testDatabaseUrl(), git = { tip: 'c1' }, a = hopper(url, git), b = hopper(url, git);
    a.r.save({ ...SAVE, env: {} }, 'Pat');
    await Promise.all([a.r.tick(), b.r.tick()]);
    expect(a.begun.length + b.begun.length).toBe(1);
  });

  it('records a failed refresh, lists it, keeps the older indexed commit, and tries again on demand or at the next commit', async () => {
    const git = { tip: 'c1' }; let exit = 0;
    const h = hopper(testDatabaseUrl(), git, { result: () => ({ exit }) });
    h.r.save({ ...SAVE, env: {} }, 'Pat');
    await h.r.tick(); await h.settle();
    expect(h.r.failed()).toEqual([]);
    git.tip = 'c2'; exit = 1;
    await h.r.tick(); await h.settle();
    await h.r.tick();
    expect(h.begun).toEqual([]);
    expect(h.r.failed()).toEqual([expect.objectContaining({ indexed: expect.objectContaining({ commit: 'c1' }), stale: true, lastRun: expect.objectContaining({ outcome: 'failed', exit: 1 }) })]);
    expect(h.events.at(-1)).toEqual({ type: 'index_refresh.run_failed', data: expect.objectContaining({ server: 'graph', repo: 'acme/app', commit: 'c2', exit: 1, outcome: 'failed' }) });
    exit = 0;
    expect(await h.r.runNow('graph', 'acme/app', 'Pat')).toMatchObject({ run: { trigger: 'now', commit: 'c2', by: 'Pat' } });
    expect(await h.r.runNow('graph', 'acme/app', 'Pat')).toMatchObject({ status: 409 });
    expect(h.r.remove('graph', 'acme/app', 'Pat')).toMatchObject({ status: 409 });
    await h.settle();
    expect(h.r.failed()).toEqual([]);
    expect(h.r.remove('graph', 'acme/app', 'Pat')).toBe(true);
    expect(h.r.view()).toEqual([]);
  });

  it('starts an interrupted refresh again for the same commit', async () => {
    const started = new Set<string>(), h = hopper(testDatabaseUrl(), { tip: 'c1' }, { started });
    h.r.save({ ...SAVE, env: {} }, 'Pat');
    await h.r.tick();
    started.add(h.begun[0]!); // its box started on a hopper that stopped
    await h.settle();
    expect(h.r.view()[0]!.lastRun).toMatchObject({ outcome: 'interrupted' });
    await h.r.tick(); await h.settle();
    expect(h.r.view()[0]).toMatchObject({ indexed: { commit: 'c1' }, stale: false });
  });

  it('takes the grant back when what runs changes, and starts none while off, while it cannot run or with no tip', async () => {
    const git: { tip: string; problem?: string } = { tip: 'c1' }, h = hopper(testDatabaseUrl(), git);
    h.r.save(SAVE, 'Pat'); h.r.grant('graph', 'acme/app', 'Pat');
    expect(h.r.save({ server: 'graph', repo: 'acme/app', on: false }, 'Pat')).toMatchObject({ refresh: { on: false, grant: { by: 'Pat' } } });
    await h.r.tick();
    expect((h.r.save({ server: 'graph', repo: 'acme/app', on: true, command: 'spannercg sync --force' }, 'Pat') as { refresh: object }).refresh).not.toHaveProperty('grant');
    await h.r.tick();
    expect(h.r.save({ server: 'graph', repo: 'acme/app', env: { CREDS: { file: 'OTHER' } } }, 'Pat')).toMatchObject({ refresh: { waits: expect.stringContaining('does not give OTHER') } });
    h.r.save({ server: 'graph', repo: 'acme/app', env: {} }, 'Pat');
    git.problem = 'the remote said no';
    await h.r.tick();
    expect(h.r.view()[0]!.landing).toEqual({ problem: 'the remote said no', at: expect.any(String) });
    expect(await h.r.runNow('graph', 'acme/app', 'Pat')).toMatchObject({ status: 502 });
    expect(h.begun).toEqual([]);
    expect(h.r.save({ ...SAVE, server: 'none' }, 'Pat')).toMatchObject({ status: 404 });
    expect(h.r.save({ ...SAVE, scip: ['../x'] }, 'Pat')).toMatchObject({ status: 400 });
    expect(h.r.grant('graph', 'acme/app', 'Pat')).toMatchObject({ status: 409 });
  });

  it('the step schedules leave its runs alone, and the sweep keeps the run that says the indexed commit', async () => {
    const git = { tip: 'c0' }; let exit = 0;
    const h = hopper(testDatabaseUrl(), git, { result: () => ({ exit }) });
    h.r.save({ ...SAVE, env: {} }, 'Pat');
    await h.r.tick();
    h.schedules.tick();
    await h.settle();
    exit = 1;
    for (let i = 1; i <= 3; i++) { git.tip = `c${i}`; await h.r.tick(); await h.settle(); }
    h.store.stepSchedules.sweep(1);
    expect(h.r.view()[0]).toMatchObject({ indexed: { commit: 'c0' }, lastRun: { commit: 'c3' } });
    expect(h.r.runs('graph', 'acme/app')!.runs).toHaveLength(2);
    expect(h.types().filter((t) => t.startsWith('step_schedule.'))).toEqual([]);
  });
});
