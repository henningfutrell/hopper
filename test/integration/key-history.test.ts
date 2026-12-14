// Issue #3407: for each grant and API token, who it belongs to, what it did and when. Each request made with a grant's API
// token is one entry of its key history — allowed or refused, with the reason —, and so is each step of its life; the list of
// grants and tokens says when and from where each was last used; the history is read through the API and the operator CLI;
// a revoked key keeps its history; the admin's retention removes old entries; no entry holds a token or a full hash. Real
// daemon, real HTTP server; OpenFGA and the container runtime are doubles at their ports.
//
// Feature: the key history
//   Scenario: an agent reads, changes and is refused with a grant's API token; its grant names each request
//   Scenario: two grants of one user are told apart; a revoked grant's token is refused and recorded
//   Scenario: the operator CLI reads the same history
//   Scenario: the admin's retention removes old entries at once
import { createHash } from 'node:crypto';
import { afterEach, describe, expect, it } from 'vitest';
import { runCli, type CliIo } from '../../src/cli.ts';
import { openDb } from '../../src/store/db.ts';
import { startTestApp, tempDbPath, type TestApp } from '../support/app.ts';
import { databaseUrlFor } from '../support/database.ts';
import { createFakeAuthorizationServer } from '../support/fake-authorization-server.ts';
import { createFakeContainerRuntime } from '../support/fake-container-runtime.ts';
import { rawRequest } from '../support/http.ts';
import { KEY } from '../support/webhooks.ts';

let t: TestApp | undefined;
const cleanups: (() => unknown)[] = [];
afterEach(async () => {
  await t?.stop();
  t = undefined;
  for (const c of cleanups.splice(0)) await c();
});

async function boot(): Promise<TestApp> {
  const db = tempDbPath();
  cleanups.push(db.cleanup);
  t = await startTestApp({ dbPath: db.dbPath, secrets: { HOPPER_MASTER_KEY: KEY }, seams: { containerRuntime: createFakeContainerRuntime(), authorizationServer: createFakeAuthorizationServer() } });
  return t;
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- tests read loose JSON
type Answer = { status: number; body: any; text: string };
const parsed = (r: { status: number; text: string }): Answer => ({ status: r.status, text: r.text, body: r.text ? JSON.parse(r.text) : undefined });
const agent = async (a: TestApp, method: 'GET' | 'POST', path: string, token: string, body?: unknown): Promise<Answer> => parsed(await rawRequest(a.url, {
  method, path, headers: { authorization: `Bearer ${token}`, ...(body === undefined ? {} : { 'content-type': 'application/json' }) }, ...(body === undefined ? {} : { body: JSON.stringify(body) }),
}));
const refresh = async (a: TestApp, token: string): Promise<Answer> =>
  parsed(await rawRequest(a.url, { method: 'POST', path: '/ui/auth/token/refresh', body: JSON.stringify({ refresh: token }), headers: { 'content-type': 'application/json' } }));
async function ui(a: TestApp, session: string, body: Record<string, unknown>, path = '/ui/api/api-tokens'): Promise<Answer> {
  const r = await a.ui(path, body, { token: session });
  return { status: r.status, body: r.body, text: JSON.stringify(r.body) };
}
const mint = (a: TestApp, session: string, body: Record<string, unknown>) => ui(a, session, { action: 'mint', label: 'Grok Bot', holder: 'grok-bot', role: 'operator', ...body });
const history = async (a: TestApp, session: string, id: string, query = ''): Promise<Answer> =>
  parsed(await rawRequest(a.url, { method: 'GET', path: `/api/api-tokens/${id}/usage${query}`, headers: { 'x-hopper-session': session } }));
const sha = (s: string): string => createHash('sha256').update(s, 'utf8').digest('hex');

describe('the key history (issue #3407)', () => {
  it('names each request of a grant\'s API token — a read, a change, a refusal — and each step of its life', async () => {
    const a = await boot();
    const session = await a.login();
    const m = await mint(a, session, { scopes: ['queue:read', 'api-tokens:edit'] });
    expect(m.status, m.text).toBe(200);
    const grant = m.body.grant as string;
    const other = await mint(a, session, { label: 'Other', holder: 'other', scopes: ['queue:read'] });

    const r = await refresh(a, m.body.refresh);
    expect(r.status, r.text).toBe(200);
    const token = r.body.token as string;
    expect((await agent(a, 'GET', '/api/queue', token)).status).toBe(200);
    // A change: it revokes the other grant.
    const revoked = await agent(a, 'POST', '/ui/api/api-tokens', token, { action: 'revoke', id: other.body.grant });
    expect(revoked.status, revoked.text).toBe(200);
    // Refused by its scopes before any route runs, and by a route's own rule.
    expect((await agent(a, 'GET', '/api/questions', token)).status).toBe(403);
    const minted = await agent(a, 'POST', '/ui/api/api-tokens', token, { action: 'mint', label: 'x', scopes: ['queue:read'] });
    expect(minted.status).toBe(403);

    const h = await history(a, session, grant);
    expect(h.status, h.text).toBe(200);
    expect(h.body.credential).toMatchObject({ id: grant, kind: 'grant', label: 'Grok Bot', holder: 'grok-bot', live: true });
    expect(h.body.credential.lastUsedFrom).toMatch(/127\.0\.0\.1/);
    const requests = h.body.uses.filter((u: { kind: string }) => u.kind === 'request');
    expect(requests.map((u: { method: string; path: string; outcome: string }) => `${u.method} ${u.path} ${u.outcome}`)).toEqual([
      'POST /ui/api/api-tokens refused', 'GET /api/questions refused', 'POST /ui/api/api-tokens allowed', 'GET /api/queue allowed',
    ]);
    const tokenId = sha(token).slice(0, 16);
    expect(requests[0]).toMatchObject({ credential: { tokenId, grantId: grant, label: 'Grok Bot' }, route: '/ui/api/api-tokens', action: 'mint', status: 403, reason: expect.stringMatching(/may not mint/) });
    expect(requests[1]).toMatchObject({ status: 403, reason: expect.stringMatching(/questions:read/) });
    expect(requests[2]).toMatchObject({ action: 'revoke', target: `id=${other.body.grant}`, status: 200 });
    // The grant's life: minted, its first token, the refresh and the new token.
    const steps = h.body.uses.filter((u: { kind: string }) => u.kind === 'lifecycle').map((u: { action: string }) => u.action);
    expect(steps).toEqual(expect.arrayContaining(['api_grant.minted', 'api_token.minted', 'api_grant.refreshed']));
    // The list says when and from where it was last used: its last request.
    const listed = parsed(await rawRequest(a.url, { method: 'GET', path: '/api/api-tokens', headers: { 'x-hopper-session': session } }));
    const view = listed.body.grants.find((g: { id: string }) => g.id === grant);
    expect(view.lastUsedAt).toBe(requests[0].at);
    expect(view.lastUsedFrom).toMatch(/127\.0\.0\.1/);
    // The filters: refused only, a route, a page at a time.
    expect((await history(a, session, grant, '?result=refused')).body.uses).toHaveLength(2);
    expect((await history(a, session, grant, '?route=/api/queue')).body.uses).toHaveLength(1);
    const p1 = await history(a, session, grant, '?limit=2');
    expect(p1.body.uses).toHaveLength(2);
    const p2 = await history(a, session, grant, `?limit=2&cursor=${encodeURIComponent(p1.body.next)}`);
    expect(p2.body.uses[0].at <= p1.body.uses[1].at).toBe(true);
    expect((await history(a, session, grant, '?since=yesterday')).status).toBe(400);
    expect((await history(a, session, 'ffffffffffffffff')).status).toBe(404);

    // The revoked grant keeps its history; its steps say so.
    const gone = await history(a, session, other.body.grant);
    expect(gone.body.credential).toMatchObject({ kind: 'grant', live: false, label: 'Other' });
    expect(gone.body.uses.map((u: { action: string }) => u.action)).toContain('api_grant.revoked');

    // No token, refresh token or full hash in any entry.
    const raw = openDb(databaseUrlFor(a.dbPath));
    const stored = JSON.stringify([raw.all('SELECT * FROM credential_uses'), raw.all('SELECT * FROM credential_last_uses')]);
    raw.close();
    for (const secret of [token, m.body.token, m.body.refresh, r.body.refresh]) {
      expect(stored).not.toContain(secret.slice(10));
      expect(stored).not.toContain(sha(secret));
    }
    expect(h.text).not.toContain(token.slice(10));
  });

  it('records a revoked token\'s request under its owner; the operator CLI reads the history', async () => {
    const a = await boot();
    const session = await a.login();
    const m = await mint(a, session, { scopes: ['queue:read'] });
    const token = m.body.token as string;
    expect((await agent(a, 'GET', '/api/queue', token)).status).toBe(200);
    expect((await ui(a, session, { action: 'revoke', id: m.body.grant })).status).toBe(200);
    const refused = await agent(a, 'GET', '/api/queue', token);
    expect(refused.status).toBe(401);
    const h = await history(a, session, m.body.grant);
    const tokenId = sha(token).slice(0, 16);
    const byToken = await history(a, session, tokenId);
    expect(byToken.status, byToken.text).toBe(200);
    expect(byToken.body.credential).toMatchObject({ id: tokenId, kind: 'api-token', live: false });
    expect(byToken.body.uses[0]).toMatchObject({ kind: 'request', status: 401, outcome: 'refused', reason: expect.stringMatching(/unknown, revoked or expired/) });
    expect(byToken.body.uses.map((u: { action?: string }) => u.action)).toContain('api_token.ended');
    // The grant's own page lists the steps of its life; the token's refusal names only the token, as its grant is gone.
    expect(h.body.uses.map((u: { action?: string }) => u.action)).toContain('api_grant.revoked');

    const out: string[] = [], err: string[] = [];
    const io: CliIo = { env: { HOPPER_DATABASE_URL: databaseUrlFor(a.dbPath) }, stdin: () => '', out: (x) => out.push(x), err: (x) => err.push(x) };
    const code = await runCli(['token', 'usage', tokenId, '--result', 'refused', '--url', a.url], io);
    expect(code, err.join('')).toBe(0);
    const page = JSON.parse(out.join('')) as { credential: { id: string }; uses: { status: number }[] };
    expect(page.credential.id).toBe(tokenId);
    expect(page.uses.map((u) => u.status)).toEqual([401]);
    expect(await runCli(['token', 'usage', '--url', a.url], { ...io, out: () => {}, err: () => {} })).not.toBe(0);
  });

  it('the admin\'s retention removes the entries past it at once', async () => {
    const a = await boot();
    const session = await a.login();
    const m = await mint(a, session, { scopes: ['queue:read'] });
    expect((await agent(a, 'GET', '/api/queue', m.body.token)).status).toBe(200);
    const raw = openDb(databaseUrlFor(a.dbPath));
    try {
      raw.run("UPDATE credential_uses SET at = '2026-01-01T00:00:00.000Z' WHERE kind = 'request'");
      const before = (await history(a, session, m.body.grant)).body.uses.length;
      const s = await ui(a, session, { usageRetentionDays: 30 }, '/ui/api/api-tokens/settings');
      expect(s.status, s.text).toBe(200);
      expect(s.body.usageRetentionDays).toBe(30);
      const after = await history(a, session, m.body.grant);
      expect(after.body.uses.length).toBe(before - 1);
      expect(after.body.uses.some((u: { kind: string }) => u.kind === 'request')).toBe(false);
      expect((await ui(a, session, { usageRetentionDays: 0 }, '/ui/api/api-tokens/settings')).status).toBe(400);
    } finally { raw.close(); }
  });
});
