// Issue #3489: `hopper repo list|add|remove`, through the real CLI, daemon, store and HTTP edge; GitHub is a fake on loopback.
//
// Feature: job repositories from the CLI
//   Scenario: list prints each connected account with its job repositories, never a token or a code
//   Scenario: a repository added from the CLI shows in Sources, and its issues become jobs; removed, the account stays connected
//   Scenario: a repository made after the last read is added right away
//   Scenario: an unreachable or ambiguous one exits 2 and changes nothing; --source settles which account
//   Scenario: the route is an admin's
//   Scenario: the refusal for an unregistered repository, and the help, name the commands
import { afterEach, describe, expect, it } from 'vitest';
import { loadSignInConfig } from '../../src/auth/index.ts';
import { runCli, type CliIo } from '../../src/cli.ts';
import type { ConnectedAccountStatus, Job } from '../../src/domain/types.ts';
import { createUiSessions } from '../../src/http/ui/sessions.ts';
import { startTestApp, tempDbPath, type TestApp } from '../support/app.ts';
import { databaseUrlFor } from '../support/database.ts';
import { createFakeGitHub } from '../support/fake-forges.ts';
import { waitFor } from '../support/wait.ts';

const SLEEP = '{"op":"sleep","ms":60000}';
const apps: TestApp[] = [];
const cleanups: (() => unknown)[] = [];
afterEach(async () => {
  for (const a of apps.splice(0)) await a.stop();
  for (const c of cleanups.splice(0)) await c();
});

async function setup(o: { second?: boolean } = {}) {
  const github = await createFakeGitHub({ clientId: 'gh-client-id', issues: [
    { repo: 'acme/api', number: 1, title: 'Work', body: SLEEP, author: 'ada', labels: ['hopper'] },
    { repo: 'ada/tools', number: 2, title: 'Home', body: SLEEP, author: 'ada', labels: ['hopper'] },
  ] });
  cleanups.push(() => github.close());
  github.tokens.set('github_pat_ada', 'ada');
  github.tokens.set('github_pat_work', 'ada-work');
  const db = tempDbPath();
  cleanups.push(db.cleanup);
  const app = await startTestApp({
    dbPath: db.dbPath,
    plugins: { jobSources: [{ name: 'github-account', plugin: 'github-account', options: { executor: 'scripted' } }] },
    env: { HOPPER_GITHUB_URL: github.url, HOPPER_GITHUB_CLIENT_ID: 'gh-client-id' },
  });
  apps.push(app);
  const token = await app.login();
  const post = (body: Record<string, unknown>, t = token) => app.ui<ConnectedAccountStatus>('/ui/api/connected-accounts', { provider: 'github', ...body }, { token: t });
  expect((await post({ action: 'connect-token', token: 'github_pat_ada' })).body.state).toBe('connected');
  if (o.second) expect((await post({ action: 'add-token', token: 'github_pat_work' })).body.state).toBe('connected');
  const hopper = async (...argv: string[]) => {
    const out: string[] = [], err: string[] = [];
    const io: CliIo = { env: { HOPPER_DATABASE_URL: databaseUrlFor(app.dbPath) }, stdin: () => '', out: (x) => out.push(x), err: (x) => err.push(x) };
    const code = await runCli(['repo', ...argv, '--url', app.url], io);
    return { code, text: out.join(''), err: err.join('') };
  };
  const accounts = async () => (await app.api<{ accounts: ConnectedAccountStatus[] }>('GET', '/api/connected-accounts')).body.accounts;
  return { app, github, post, hopper, accounts };
}

/** A session of the admin user with the operator role, minted as the operator CLI mints one. */
function operatorSession(a: TestApp): string {
  const { instance } = a.app;
  const sessions = createUiSessions({
    repo: instance.uiSessions, clock: { now: () => new Date() },
    signIn: { config: () => loadSignInConfig(instance.signInConfig.read()), checkGateway: async () => ({ ok: false as const, status: 403 as const, error: 'none' }) },
  });
  return sessions.create({ role: 'operator', identity: { realm: 'cli', subject: 'operator', name: 'operator', groups: [] }, userId: 'admin', lastsMs: 60_000 }).token;
}

describe('job repositories from the CLI', () => {
  it('adds one, which Sources shows and Intake takes, lists it, and removes it; again changes nothing', async () => {
    const { app, hopper, accounts } = await setup();
    const added = await hopper('add', 'acme/api', '--json');
    expect(added).toMatchObject({ code: 0, err: '' });
    expect(JSON.parse(added.text)).toEqual({ repository: 'acme/api', enabled: true, changed: true, source: 'github', account: 'ada', jobRepositories: ['acme/api'] });
    expect((await accounts())[0]).toMatchObject({ state: 'connected', jobRepositories: ['acme/api'] });
    await waitFor(async () => (await app.api<{ jobs: Job[] }>('GET', '/api/jobs?limit=1000')).body.jobs.find((j) => j.source?.repo === 'acme/api'), { what: 'its issue to become a job' });
    expect(JSON.parse((await hopper('add', 'acme/api')).text)).toMatchObject({ changed: false, jobRepositories: ['acme/api'] });

    const listed = await hopper('list');
    expect(JSON.parse(listed.text)).toEqual({ accounts: [{ source: 'github', provider: 'github', account: 'ada', state: 'connected', jobRepositories: ['acme/api'] }] });

    expect(JSON.parse((await hopper('remove', 'acme/api')).text)).toMatchObject({ enabled: false, changed: true, jobRepositories: [] });
    const again = await hopper('remove', 'acme/api');
    expect(again.code).toBe(0);
    expect(JSON.parse(again.text)).toMatchObject({ enabled: false, changed: false });
    expect((await accounts())[0]).toMatchObject({ state: 'connected', jobRepositories: [] });
  });

  it('adds a repository made after the last read; refuses one nobody reaches, and changes nothing', async () => {
    const { github, hopper, accounts } = await setup();
    const none = await hopper('add', 'acme/new');
    expect(none.code).toBe(2);
    expect(none.err).toMatch(/acme\/new is not there, or not reached by github \(ada\)/);
    expect((await accounts())[0]).toMatchObject({ jobRepositories: [] });
    github.issues.push({ repo: 'acme/new', number: 3, title: 'New', body: SLEEP, author: 'ada', labels: [] });
    expect(JSON.parse((await hopper('add', 'acme/new')).text)).toMatchObject({ changed: true, jobRepositories: ['acme/new'] });
  });

  it('lists the accounts when several reach it, takes --source, and keeps a disconnected account\'s list', async () => {
    const { post, hopper, accounts } = await setup({ second: true });
    const refused = await hopper('add', 'acme/api');
    expect(refused.code).toBe(2);
    expect(refused.err).toMatch(/github \(ada\), github-2 \(ada-work\)/);
    expect((await accounts()).map((a) => a.jobRepositories)).toEqual([[], []]);
    expect(JSON.parse((await hopper('add', 'acme/api', '--source', 'github-2')).text)).toMatchObject({ source: 'github-2', account: 'ada-work' });
    // The account whose login owns it is the clear match.
    expect(JSON.parse((await hopper('add', 'ada/tools')).text)).toMatchObject({ source: 'github' });
    expect((await hopper('checks', 'acme/api')).err).toMatch(/of a further GitHub account/);
    await post({ action: 'disconnect' });
    const { text } = await hopper('list');
    expect(JSON.parse(text).accounts).toEqual([
      { source: 'github', provider: 'github', state: 'not-connected', jobRepositories: ['ada/tools'] },
      { source: 'github-2', provider: 'github', account: 'ada-work', state: 'connected', jobRepositories: ['acme/api'] },
    ]);
    expect(text).not.toContain('github_pat_');
  });

  it('is an admin\'s act', async () => {
    const { app, post, accounts } = await setup();
    const operator = operatorSession(app);
    for (const action of ['add-repository', 'remove-repository']) expect((await post({ action, repository: 'acme/api' }, operator)).status).toBe(403);
    expect((await accounts())[0]).toMatchObject({ jobRepositories: [] });
  });

  it('names the commands in the refusal for an unregistered repository, in the help and on wrong usage', async () => {
    const { hopper } = await setup();
    const checks = await hopper('checks', 'acme/api');
    expect(checks.code).toBe(2);
    expect(checks.err).toMatch(/no job repository.*hopper repo add acme\/api.*hopper repo list/);
    for (const argv of [[], ['add'], ['add', 'acme'], ['list', 'acme/api'], ['remove', 'a/b', 'c/d'], ['checks', 'a/b', '--source', 'github']]) {
      expect(await hopper(...argv)).toMatchObject({ code: 2, err: expect.stringContaining('usage: hopper repo list | add <owner/repo>') });
    }
  });
});
