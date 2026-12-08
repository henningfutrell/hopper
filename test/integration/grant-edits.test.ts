// Issue #3312: a person changes the permissions of a live grant in place — its scopes, role, box flag and limits — and
// the agent changes nothing. The grant keeps its id, its refresh token, its API tokens and its key binding; an API token
// issued before the edit gets the new permissions at its next request. The edit is checked as a mint is, bounded by the
// caller (an API token only when the admin allows it), kept in the database, and recorded. Real daemon, real HTTP
// server; OpenFGA and the container runtime are doubles at their ports.
//
// Feature: editing a grant
//   Scenario: a person widens and narrows a grant's scopes; the token it already has follows at once
//   Scenario: a person changes the role, the box flag and the limits; the token it already has follows
//   Scenario: the edit survives a restart, and the agent keeps refreshing with the refresh token it has
//   Scenario: a revoked or unknown grant, no change, a bad scope, a bad preset or bad limits are refused
//   Scenario: an API token may not edit a grant, until the admin allows it; then not past its own grant
//   Scenario: the admin turns grant edits off, or allows only some fields
//   Scenario: the operator CLI edits a grant
import { afterEach, describe, expect, it } from 'vitest';
import { createFakeAuthorizationServer } from '../support/fake-authorization-server.ts';
import { createFakeContainerRuntime } from '../support/fake-container-runtime.ts';
import { rawRequest } from '../support/http.ts';
import { runCli, type CliIo } from '../../src/cli.ts';
import { databaseUrlFor } from '../support/database.ts';
import { startTestApp, tempDbPath, type TestApp } from '../support/app.ts';
import { KEY } from '../support/webhooks.ts';

let t: TestApp | undefined;
const cleanups: (() => unknown)[] = [];
afterEach(async () => {
  await t?.stop();
  t = undefined;
  for (const c of cleanups.splice(0)) await c();
});

async function boot(dbPath?: string): Promise<TestApp> {
  let path = dbPath;
  if (path === undefined) {
    const db = tempDbPath();
    cleanups.push(db.cleanup);
    path = db.dbPath;
  }
  t = await startTestApp({
    dbPath: path, secrets: { HOPPER_MASTER_KEY: KEY },
    seams: { containerRuntime: createFakeContainerRuntime(), authorizationServer: createFakeAuthorizationServer() },
  });
  return t;
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- tests read loose JSON
type Answer = { status: number; body: any; text: string };
const parsed = (r: { status: number; text: string }): Answer => ({ status: r.status, text: r.text, body: r.text ? JSON.parse(r.text) : undefined });

async function agent(a: TestApp, method: 'GET' | 'POST', path: string, token: string, body?: unknown): Promise<Answer> {
  return parsed(await rawRequest(a.url, {
    method, path, headers: { authorization: `Bearer ${token}`, ...(body === undefined ? {} : { 'content-type': 'application/json' }) },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  }));
}
const refresh = async (a: TestApp, token: string): Promise<Answer> =>
  parsed(await rawRequest(a.url, { method: 'POST', path: '/ui/auth/token/refresh', body: JSON.stringify({ refresh: token }), headers: { 'content-type': 'application/json' } }));
async function ui(a: TestApp, session: string, body: Record<string, unknown>, path = '/ui/api/api-tokens'): Promise<Answer> {
  const r = await a.ui(path, body, { token: session });
  return { status: r.status, body: r.body, text: JSON.stringify(r.body) };
}
const mint = (a: TestApp, session: string, body: Record<string, unknown>) => ui(a, session, { action: 'mint', label: 'Grok Bot', holder: 'grok-bot', ...body });
const edit = (a: TestApp, session: string, id: string, body: Record<string, unknown>) => ui(a, session, { action: 'update', id, ...body });
const jobOf = (a: TestApp, key: string, repo: string) =>
  a.user().store.jobs.create({ executor: 'test', payload: {}, goal: 'g' }, 50, { source: 'manual', kind: 'manual', key, repo });

describe('editing a grant (issue #3312)', () => {
  it('widens and narrows a grant\'s scopes; the API token it already has follows at its next request', async () => {
    const a = await boot();
    const session = await a.login();
    const m = await mint(a, session, { scopes: ['queue:read'], role: 'operator' });
    expect(m.status, m.text).toBe(200);
    const token = m.body.token as string;
    expect((await agent(a, 'GET', '/api/questions', token)).status).toBe(403);

    const widened = await edit(a, session, m.body.grant, { addScopes: ['questions:read'] });
    expect(widened.status, widened.text).toBe(200);
    expect(widened.body).toMatchObject({ id: m.body.grant, scopes: ['questions:read', 'queue:read'], role: 'operator' });
    expect((await agent(a, 'GET', '/api/questions', token)).status).toBe(200);

    const narrowed = await edit(a, session, m.body.grant, { removeScopes: ['queue:read'] });
    expect(narrowed.body.scopes).toEqual(['questions:read']);
    const refused = await agent(a, 'GET', '/api/queue', token);
    expect(refused.status, refused.text).toBe(403);
    expect(refused.body.error).toMatch(/queue:read/);

    // A preset replaces the set, as at a mint.
    const preset = await edit(a, session, m.body.grant, { preset: 'read-only' });
    expect(preset.status, preset.text).toBe(200);
    expect(preset.body.scopes).toEqual(['*:read']);
    expect((await agent(a, 'GET', '/api/queue', token)).status).toBe(200);

    // Recorded, with who changed it and the permissions before and after; never a token.
    const events = await a.api('GET', '/api/events?limit=50&types=api_grant.updated', undefined, { 'x-hopper-session': session });
    const updated = (events.body.events ?? events.body) as { type: string; data: Record<string, unknown> }[];
    expect(updated.map((e) => e.data.fields)).toEqual(expect.arrayContaining([['scopes']]));
    expect(updated.find((e) => JSON.stringify(e.data.after).includes('questions:read') && JSON.stringify(e.data.before).includes('"queue:read"]'))?.data)
      .toMatchObject({ grant: m.body.grant, label: 'Grok Bot', holder: 'grok-bot', via: 'ui', by: expect.any(String), before: { scopes: ['queue:read'] }, after: { scopes: ['questions:read', 'queue:read'] } });
    expect(JSON.stringify(updated)).not.toContain(token);
  });

  it('changes the role, the box flag and the limits; the API token it already has follows', async () => {
    const a = await boot();
    const session = await a.login();
    const m = await mint(a, session, { scopes: ['*'], role: 'viewer' });
    const token = m.body.token as string;
    const mine = jobOf(a, 'k-mine', 'acme/app');
    const theirs = jobOf(a, 'k-theirs', 'acme/other');
    // A viewer may not cancel a job.
    expect((await agent(a, 'POST', `/ui/api/jobs/${theirs.id}/cancel`, token, {})).status).toBe(403);

    const raised = await edit(a, session, m.body.grant, { role: 'operator', box: true, limits: { repos: ['Acme/App'] } });
    expect(raised.status, raised.text).toBe(200);
    expect(raised.body).toMatchObject({ role: 'operator', box: true, limits: { repos: ['acme/app'] } });
    const listed = await a.api('GET', '/api/api-tokens', undefined, { 'x-hopper-session': session });
    expect(listed.body.grants).toEqual([expect.objectContaining({ id: m.body.grant, role: 'operator', box: true, limits: { repos: ['acme/app'] } })]);

    expect((await agent(a, 'POST', `/ui/api/jobs/${theirs.id}/cancel`, token, {})).status).toBe(403);
    // Within the limit, an operator's act passes the grant (the job may have ended meanwhile: 409).
    const ok = await agent(a, 'POST', `/ui/api/jobs/${mine.id}/cancel`, token, {});
    expect([200, 409], ok.text).toContain(ok.status);

    // An empty list ends that limit; the role goes down again.
    const freed = await edit(a, session, m.body.grant, { role: 'viewer', box: false, limits: { repos: [] } });
    expect(freed.status, freed.text).toBe(200);
    expect(freed.body.limits).toBeUndefined();
    expect(freed.body).toMatchObject({ role: 'viewer', box: false });
    const other = jobOf(a, 'k-other', 'acme/other');
    expect((await agent(a, 'POST', `/ui/api/jobs/${other.id}/cancel`, token, {})).status).toBe(403);
  });

  it('survives a restart; the agent keeps refreshing with the refresh token it has', async () => {
    const db = tempDbPath();
    cleanups.push(db.cleanup);
    let a = await boot(db.dbPath);
    const session = await a.login();
    const m = await mint(a, session, { scopes: ['queue:read'], role: 'operator' });
    expect((await edit(a, session, m.body.grant, { scopes: ['questions:read', 'queue:read'] })).status).toBe(200);
    await a.stop();
    t = undefined;
    a = await boot(db.dbPath);
    const r = await refresh(a, m.body.refresh);
    expect(r.status, r.text).toBe(200);
    expect(r.body.grant).toBe(m.body.grant);
    expect((await agent(a, 'GET', '/api/questions', r.body.token)).status).toBe(200);
    const listed = await a.api('GET', '/api/api-tokens', undefined, { 'x-hopper-session': await a.login() });
    expect(listed.body.grants).toEqual([expect.objectContaining({ id: m.body.grant, scopes: ['questions:read', 'queue:read'] })]);
  });

  it('refuses a revoked or unknown grant, no change, a bad scope, a bad preset and bad limits', async () => {
    const a = await boot();
    const session = await a.login();
    const m = await mint(a, session, { scopes: ['queue:read'] });
    const id = m.body.grant as string;
    expect((await edit(a, session, id, { scopes: ['queue:read'] })).status).toBe(400);
    expect((await edit(a, session, id, { addScopes: ['nothing:here'] })).body.error).toMatch(/names no route/);
    expect((await edit(a, session, id, { preset: 'no-such-preset' })).status).toBe(400);
    expect((await edit(a, session, id, { limits: { repos: ['not-a-repo'] } })).status).toBe(400);
    expect((await edit(a, session, id, { removeScopes: ['queue:read'] })).body.error).toMatch(/at least one scope/);
    expect((await edit(a, session, '0123456789abcdef', { addScopes: ['questions:read'] })).status).toBe(404);
    expect((await ui(a, session, { action: 'revoke', id })).status).toBe(200);
    expect((await edit(a, session, id, { addScopes: ['questions:read'] })).status).toBe(404);
  });

  it('an API token may not edit a grant until the admin allows it; then not past its own grant', async () => {
    const a = await boot();
    const session = await a.login();
    const target = await mint(a, session, { scopes: ['queue:read'], role: 'viewer' });
    const editor = await mint(a, session, { scopes: ['api-tokens:edit.update', 'queue:read', 'questions:read'], role: 'operator' });
    const id = target.body.grant as string;
    const asToken = (body: Record<string, unknown>) => agent(a, 'POST', '/ui/api/api-tokens', editor.body.token, { action: 'update', id, ...body });

    const off = await asToken({ addScopes: ['questions:read'] });
    expect(off.status, off.text).toBe(403);
    expect(off.body.error).toMatch(/API token may not edit a grant/);

    const allowed = await ui(a, session, { grantEdits: { apiTokens: true } }, '/ui/api/api-tokens/settings');
    expect(allowed.status, allowed.text).toBe(200);
    expect(allowed.body.grantEdits).toEqual({ on: true, apiTokens: true, fields: ['scopes', 'role', 'box', 'limits'] });

    const done = await asToken({ addScopes: ['questions:read'] });
    expect(done.status, done.text).toBe(200);
    for (const [body, why] of [
      [{ addScopes: ['jobs:cancel'] }, /beyond its own grant/],
      [{ scopes: ['*'] }, /beyond its own grant/],
      [{ role: 'admin' }, /above its editor/],
      [{ box: true }, /box/],
    ] as const) {
      const r = await asToken(body);
      expect(r.status, r.text).toBe(403);
      expect(r.body.error).toMatch(why);
    }
    // Still as the last allowed edit left it.
    const listed = await a.api('GET', '/api/api-tokens', undefined, { 'x-hopper-session': session });
    expect(listed.body.grants.find((g: { id: string }) => g.id === id)).toMatchObject({ role: 'viewer', box: false, scopes: ['queue:read', 'questions:read'].sort() });
    // A mint is still refused to an API token. A limited grant's token names no repository here: refused as for any setting.
    expect((await agent(a, 'POST', '/ui/api/api-tokens', editor.body.token, { action: 'mint', label: 'x', scopes: ['*:read'] })).status).toBe(403);
    const limited = await mint(a, session, { scopes: ['api-tokens:edit.update'], limits: { repos: ['acme/app'] } });
    expect((await agent(a, 'POST', '/ui/api/api-tokens', limited.body.token, { action: 'update', id, removeScopes: ['questions:read'] })).status).toBe(403);
  });

  it('the admin turns grant edits off, or allows only some fields', async () => {
    const a = await boot();
    const session = await a.login();
    const m = await mint(a, session, { scopes: ['queue:read'], role: 'operator' });
    const id = m.body.grant as string;
    const only = await ui(a, session, { grantEdits: { fields: ['scopes'] } }, '/ui/api/api-tokens/settings');
    expect(only.body.grantEdits.fields).toEqual(['scopes']);
    expect((await edit(a, session, id, { addScopes: ['questions:read'] })).status).toBe(200);
    const role = await edit(a, session, id, { role: 'viewer' });
    expect(role.status, role.text).toBe(403);
    expect(role.body.error).toMatch(/role/);

    expect((await ui(a, session, { grantEdits: { on: false } }, '/ui/api/api-tokens/settings')).status).toBe(200);
    const off = await edit(a, session, id, { removeScopes: ['questions:read'] });
    expect(off.status).toBe(403);
    expect(off.body.error).toMatch(/turned grant edits off/);
    const events = await a.api('GET', '/api/events?limit=50&types=api_tokens.settings_changed', undefined, { 'x-hopper-session': session });
    const changed = (events.body.events ?? events.body) as { data: Record<string, unknown> }[];
    expect(changed.map((e) => e.data.grantEdits)).toEqual(expect.arrayContaining([{ on: false, apiTokens: false, fields: ['scopes'] }]));
    expect((await ui(a, session, {}, '/ui/api/api-tokens/settings')).status).toBe(400);
  });

  it('the operator CLI edits a grant', async () => {
    const a = await boot();
    const out: string[] = [];
    const err: string[] = [];
    const io: CliIo = { env: { HOPPER_DATABASE_URL: databaseUrlFor(a.dbPath) }, stdin: () => '', out: (x) => out.push(x), err: (x) => err.push(x) };
    const hopper = async (argv: string[]) => {
      out.length = 0;
      err.length = 0;
      const code = await runCli([...argv, '--url', a.url], io);
      return { code, out: out.join(''), err: err.join('') };
    };
    const minted = await hopper(['token', 'mint', '--label', 'grok-bot', '--scope', 'queue:read', '--role', 'operator']);
    expect(minted.code, minted.err).toBe(0);
    const m = JSON.parse(minted.out) as { grant: string; token: string };
    const edited = await hopper(['token', 'edit', m.grant, '--add-scope', 'questions:read', '--box', '--repo', 'acme/app']);
    expect(edited.code, edited.err).toBe(0);
    expect(JSON.parse(edited.out)).toMatchObject({ id: m.grant, scopes: ['questions:read', 'queue:read'], box: true, limits: { repos: ['acme/app'] } });
    expect((await agent(a, 'GET', '/api/questions', m.token)).status).toBe(200);
    const back = await hopper(['token', 'edit', m.grant, '--remove-scope', 'questions:read', '--no-box', '--no-limits']);
    expect(back.code, back.err).toBe(0);
    expect(JSON.parse(back.out)).toMatchObject({ scopes: ['queue:read'], box: false });
    expect(JSON.parse(back.out).limits).toBeUndefined();
    expect(await hopper(['token', 'edit', m.grant])).toMatchObject({ code: 2 });
    expect(await hopper(['token', 'edit', m.grant, '--box', '--no-box'])).toMatchObject({ code: 2 });
  });
});
