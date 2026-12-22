// Issue #3456 part 4 through the real composition root, HTTP server, saga coordinator and operator CLI: an admin saves the
// refresh of a shared index, grants it the vault and runs it; its box runs the command on the landing commit's checkout; the
// registry's view, the health list and the command line show it; a job of the repository is told how fresh the index is. The
// container runtime is a double at its port; the first test has no GitHub account, the second a fake GitHub with real git.
import { execFileSync } from 'node:child_process';
import { afterEach, describe, expect, it } from 'vitest';
import { runCli, type CliIo } from '../../src/cli.ts';
import type { Executor } from '../../src/domain/ports.ts';
import type { IndexRefreshView } from '../../src/domain/index-refresh.ts';
import { NEED_LABEL } from '../../src/sandbox/need-box.ts';
import { databaseUrlFor } from '../support/database.ts';
import { createFakeAuthorizationServer } from '../support/fake-authorization-server.ts';
import { createFakeContainerRuntime } from '../support/fake-container-runtime.ts';
import { branchesOf, seedCommit, start, stopGitProxies } from '../support/git-proxy.ts';
import { boot, stopAll, type Booted } from '../support/read-only-check.ts';
import { waitFor } from '../support/wait.ts';

afterEach(async () => { await stopAll(); await stopGitProxies(); });
const REGISTRY = { servers: { graph: { type: 'stdio', command: 'spannercg', args: ['serve', '--mcp'], attach: true } }, all: ['graph'], orgs: {}, repos: {}, machines: {} };

async function hopper(b: Booted, argv: string[]) {
  const out: string[] = [], err: string[] = [];
  const io: CliIo = { env: { HOPPER_DATABASE_URL: databaseUrlFor(b.a.dbPath) }, stdin: () => '', out: (x) => out.push(x), err: (x) => err.push(x) };
  const code = await runCli([...argv, '--url', b.a.url], io);
  return { code, out: out.join(''), err: err.join('') };
}

describe('the refresh of a shared index (issue #3456)', () => {
  it('is saved, granted, listed and removed from the command line and the API, by an admin only', async () => {
    const b = await boot([]);
    const post = (body: unknown, token: string | undefined = b.token) => b.a.ui('/ui/api/mcp-registry/refresh', body, token ? { token } : {});
    expect((await b.a.ui('/ui/api/mcp-registry', REGISTRY, { token: b.token })).status).toBe(200);
    expect((await b.a.ui('/ui/api/vault', { action: 'set', name: 'WRITER', value: 'writer-key-value' }, { token: b.token })).status).toBe(200);
    expect(await b.a.user().vault.saveTemplate({ name: 'writer', image: 'ghcr.io/example/box:graph', secrets: ['WRITER'] }, 'a person')).toEqual({ ok: true });
    expect((await b.a.ui('/ui/api/vault', { action: 'approve-template', name: 'writer' }, { token: b.token })).status).toBe(200);

    const saved = await hopper(b, ['mcp', 'refresh', 'save', 'graph', 'octo/tools', '--template', 'writer', '--env', 'PROJECT=p1', '--file', 'CREDS=WRITER', '--scip', 'index.scip']);
    expect(saved.code, saved.err).toBe(0);
    const list = async () => (await b.a.api<{ refreshes: IndexRefreshView[] }>('GET', '/api/mcp-registry')).body.refreshes;
    expect(await list()).toEqual([expect.objectContaining({ server: 'graph', repo: 'octo/tools', on: true, command: 'spannercg sync', scip: ['index.scip'], env: { PROJECT: { value: 'p1' }, CREDS: { file: 'WRITER' } }, stale: false, waits: expect.stringContaining('no vault grant for WRITER') })]);
    expect((await post({ action: 'save', server: 'none', repo: 'octo/tools', template: 'writer' })).status).toBe(404);
    expect((await post({ action: 'save', server: 'graph', repo: 'octo/tools', scip: ['../x'] })).status).toBe(400);
    expect((await post({ action: 'run', server: 'graph', repo: 'octo/none' })).status).toBe(404);
    expect((await post({ action: 'run', server: 'graph', repo: 'octo/tools' })).status).toBe(409);
    expect([401, 403]).toContain((await b.a.ui('/ui/api/mcp-registry/refresh', { action: 'grant', server: 'graph', repo: 'octo/tools' })).status);

    expect((await hopper(b, ['mcp', 'refresh', 'grant', 'graph', 'octo/tools'])).code).toBe(0);
    expect((await list())[0]).toMatchObject({ grant: { by: expect.any(String) } });
    // No GitHub account is connected here: the landing branch cannot be read, and the answer says so.
    expect((await post({ action: 'run', server: 'graph', repo: 'octo/tools' })).status).toBe(502);
    expect((await list())[0]!.landing).toMatchObject({ problem: expect.any(String) });

    // A refresh that failed is on the health list, and the command line's exit code says it.
    const { stepSchedules } = b.a.user().store, at = new Date().toISOString();
    stepSchedules.claim({ id: 'r1', schedule: 'refresh:graph:octo/tools', due: 'c1', commit: 'c1', trigger: 'due', box: 'x', startedAt: at });
    stepSchedules.end('r1', { endedAt: at, outcome: 'failed', exit: 1 });
    expect((await b.a.api('GET', '/api/red')).body).toMatchObject({ items: expect.arrayContaining([expect.objectContaining({ source: 'mcp-server', subsystem: 'graph', cause: 'exit code 1' })]) });
    expect((await hopper(b, ['mcp', 'refresh'])).code).toBe(1);
    expect(JSON.parse((await hopper(b, ['mcp', 'refresh', 'runs', 'graph', 'octo/tools'])).out)).toEqual([expect.objectContaining({ id: 'r1', commit: 'c1', log: '' })]);

    expect((await hopper(b, ['mcp', 'refresh', 'revoke', 'graph', 'octo/tools'])).code).toBe(0);
    expect((await hopper(b, ['mcp', 'refresh', 'remove', 'graph', 'octo/tools'])).code).toBe(0);
    expect(await list()).toEqual([]);
    expect((await b.a.events()).map((e) => e.type)).toEqual(expect.arrayContaining(['index_refresh.saved', 'index_refresh.granted', 'index_refresh.revoked', 'index_refresh.removed']));
  }, 60_000);

  it('runs once for a new landing commit, on its checkout, and a job of the repository is told the indexed commit', async () => {
    const runtime = createFakeContainerRuntime(), told: string[] = [], checkouts: string[][] = [];
    // What each box got in its work directory: the names in the checkout's tar.
    runtime.copyIn = async (_id, dir, tar) => { if (dir.endsWith('/work')) checkouts.push(execFileSync('tar', ['-tf', tar], { encoding: 'utf8' }).split('\n')); };
    const reader: Executor = { name: 'reader', idempotent: false, validate: () => null, async run(ctx) { told.push(ctx.jobRules ?? ''); return { kind: 'finished', result: { summary: 'Done.' } }; } };
    const t = await start({ seams: { containerRuntime: runtime, authorizationServer: createFakeAuthorizationServer(), executors: [reader] } });
    const token = await t.app.login(), user = t.app.user();
    const job = async () => { const j = await t.app.pull({}, { executor: 'reader', repo: 'octo/tools' }); await t.app.waitForStatus(j.id, 'finished'); return told.at(-1)!; };
    expect(await job()).not.toContain('[hopper shared index]');
    expect((await t.app.ui('/ui/api/mcp-registry', REGISTRY, { token })).status).toBe(200);
    expect(await job()).toMatch(/\[hopper shared index\](?!.*at commit)/);
    expect(await user.vault.saveTemplate({ name: 'writer', image: 'ghcr.io/example/box:graph', secrets: [] }, 'a person')).toEqual({ ok: true });
    expect((await t.app.ui('/ui/api/vault', { action: 'approve-template', name: 'writer' }, { token })).status).toBe(200);
    expect((await t.app.ui('/ui/api/mcp-registry/refresh', { action: 'save', server: 'graph', repo: 'octo/tools', template: 'writer' }, { token })).status).toBe(200);
    const tip = async () => (await branchesOf(t, 'octo/tools')).stdout.trim().split(' ')[1]!;
    const boxes = () => [...runtime.ran.values()].filter((s) => s.labels[NEED_LABEL] !== undefined);
    const view = () => user.indexRefreshes.view()[0]!;
    const indexed = async (commit: string) => { await waitFor(async () => view().indexed?.commit === commit || view().lastRun?.problem, { what: 'the refresh to end' }); expect(view()).toMatchObject({ indexed: { commit }, stale: false, lastRun: { outcome: 'succeeded' } }); };

    await user.indexRefreshes.tick();
    await indexed(await tip());
    expect(boxes()).toHaveLength(1);
    expect(checkouts).toEqual([expect.arrayContaining(['./README.md', './.git/HEAD'])]);
    await user.indexRefreshes.tick();
    expect(boxes()).toHaveLength(1);

    await seedCommit(t, 'octo/tools', 'dev', { 'b.txt': 'merged' });
    await user.indexRefreshes.tick();
    await indexed(await tip());
    expect(boxes()).toHaveLength(2);
    expect(checkouts[1]).toContain('./b.txt');
    expect(await job()).toContain(`graph has octo/tools at commit ${(await tip()).slice(0, 12)}, indexed `);
  }, 60_000);
});
