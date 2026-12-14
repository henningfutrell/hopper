// Issue #3407 part 2: the key history of the user's other keys — the metrics token, a lane pool key, a signed webhook. Each
// is listed beside the grants and tokens with its owner, when it was made, and when and from where it was last used; each
// request made with it is an entry, a refused one too, and so is each step of its life; a revoked one keeps its history; no
// entry holds the key, its secret or its full hash. Real daemon, real HTTP server; OpenFGA a double at its port.
//
// Feature: the key history of the other keys
//   Scenario: the metrics token's reads, its refusals, its mint and its revoke
//   Scenario: a lane pod's join with the issued lane pool key, and a join with the key once revoked
//   Scenario: a signed webhook's deliveries, a refused signature, and its secret made and removed
import { createHash, createHmac } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { joinHopper } from '../../src/client/join.ts';
import { openDb } from '../../src/store/db.ts';
import { lanes, startTestApp, tempDbPath, type TestApp } from '../support/app.ts';
import { databaseUrlFor } from '../support/database.ts';
import { createFakeAuthorizationServer } from '../support/fake-authorization-server.ts';
import { rawRequest } from '../support/http.ts';
import { KEY } from '../support/webhooks.ts';

let t: TestApp | undefined;
const cleanups: (() => unknown)[] = [];
afterEach(async () => {
  await t?.stop();
  t = undefined;
  for (const c of cleanups.splice(0)) await c();
});

async function boot(plugins?: Parameters<typeof startTestApp>[0]['plugins']): Promise<{ a: TestApp; session: string }> {
  const db = tempDbPath();
  cleanups.push(db.cleanup);
  t = await startTestApp({ dbPath: db.dbPath, secrets: { HOPPER_MASTER_KEY: KEY }, ...(plugins ? { plugins } : {}), seams: { authorizationServer: createFakeAuthorizationServer() } });
  return { a: t, session: await t.login() };
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- tests read loose JSON
type Answer = { status: number; body: any; text: string };
const parsed = (r: { status: number; text: string }): Answer => ({ status: r.status, text: r.text, body: r.text ? JSON.parse(r.text) : undefined });
const history = async (a: TestApp, session: string, id: string, query = ''): Promise<Answer> =>
  parsed(await rawRequest(a.url, { method: 'GET', path: `/api/api-tokens/${encodeURIComponent(id)}/usage${query}`, headers: { 'x-hopper-session': session } }));
const keys = async (a: TestApp, session: string): Promise<{ id: string; kind: string; [k: string]: unknown }[]> =>
  parsed(await rawRequest(a.url, { method: 'GET', path: '/api/api-tokens', headers: { 'x-hopper-session': session } })).body.keys;
const sha = (s: string): string => createHash('sha256').update(s, 'utf8').digest('hex');
type Use = { kind: string; action?: string; path?: string; status?: number; outcome: string; reason?: string; from?: string };
const lines = (uses: Use[]): string[] => uses.map((u) => (u.kind === 'lifecycle' ? u.action! : `${u.path} ${u.status} ${u.outcome}`));

/** No stored entry holds one of the secrets or its full hash. */
function expectNoSecret(a: TestApp, secrets: string[]): void {
  const raw = openDb(databaseUrlFor(a.dbPath));
  const stored = JSON.stringify([raw.all('SELECT * FROM credential_uses'), raw.all('SELECT * FROM credential_last_uses')]);
  raw.close();
  for (const s of secrets) {
    expect(stored).not.toContain(s);
    expect(stored).not.toContain(sha(s));
  }
}

describe('the key history of the other keys (issue #3407 part 2)', () => {
  it('records the metrics token\'s reads and refusals, its mint and its revoke', async () => {
    const { a, session } = await boot();
    const minted = await a.ui<{ token: string; by: string }>('/ui/api/usage-pull-settings/metrics-token', {}, { token: session });
    expect(minted.status).toBe(200);
    const token = minted.body.token, id = `mt-${sha(token).slice(0, 16)}`;
    const bearer = { authorization: `Bearer ${token}` };
    expect((await rawRequest(a.url, { path: '/api/usage/metrics', headers: bearer })).status).toBe(200);
    expect((await rawRequest(a.url, { path: '/api/jobs', headers: bearer })).status).toBe(401);

    const listed = (await keys(a, session)).find((k) => k.id === id);
    expect(listed).toMatchObject({ kind: 'metrics-token', label: 'metrics token', live: true, madeBy: minted.body.by, lastUsedFrom: expect.stringMatching(/127\.0\.0\.1/) });
    const h = await history(a, session, id);
    expect(h.status, h.text).toBe(200);
    expect(lines(h.body.uses)).toEqual(['/api/jobs 401 refused', '/api/usage/metrics 200 allowed', 'metrics_token.minted']);
    expect(h.body.uses[0].reason).toMatch(/reads only GET/);

    // A revoke ends it; a try with it then is recorded under its owner, and its history stays.
    expect((await a.ui('/ui/api/usage-pull-settings/metrics-token/revoke', {}, { token: session })).status).toBe(200);
    expect((await rawRequest(a.url, { path: '/api/usage/metrics', headers: bearer })).status).toBe(401);
    expect((await keys(a, session)).some((k) => k.id === id)).toBe(false);
    const gone = await history(a, session, id);
    expect(gone.body.credential).toMatchObject({ id, kind: 'metrics-token', live: false, createdAt: h.body.uses[2].at });
    expect(lines(gone.body.uses).slice(0, 2)).toEqual(['/api/usage/metrics 401 refused', 'metrics_token.revoked']);
    expectNoSecret(a, [token]);
  });

  it('records a lane pod\'s join with the issued lane pool key, and a join with it once revoked', async () => {
    const { a, session } = await boot({ executors: [{ name: 'test', plugin: 'test' }], machines: [], machineDefaults: { lanes: 1, executors: ['test'] } });
    const { key } = (await a.ui<{ key: string }>('/ui/api/machines/pool-key', { action: 'issue' }, { token: session })).body;
    const id = `lpk-${sha(key).slice(0, 16)}`;
    const dir = mkdtempSync(join(tmpdir(), 'hopper-key-history-'));
    cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
    expect((await joinHopper({ line: `${a.url}#${key}`, name: 'lanes-0', dir })).machine).toBe('lanes-0');

    expect((await keys(a, session)).find((k) => k.id === id)).toMatchObject({ kind: 'lane-pool-key', live: true, lastUsedAt: expect.any(String) });
    expect(lines((await history(a, session, id)).body.uses)).toEqual(['/client/join 200 allowed', 'lane_pool_key.issued']);

    expect((await a.ui('/ui/api/machines/pool-key', { action: 'revoke' }, { token: session })).status).toBe(200);
    await expect(joinHopper({ line: `${a.url}#${key}`, name: 'lanes-1', dir: mkdtempSync(join(dir, 'b-')) })).rejects.toThrow();
    const gone = await history(a, session, id);
    expect(gone.body.credential).toMatchObject({ id, kind: 'lane-pool-key', live: false });
    expect(lines(gone.body.uses)).toEqual(['/client/join 403 refused', 'lane_pool_key.revoked', '/client/join 200 allowed', 'lane_pool_key.issued']);
    expectNoSecret(a, [key]);
  });

  it('records a signed webhook\'s deliveries, a refused signature, and its secret made and removed', async () => {
    const jobSources = [{ name: 'alerts', plugin: 'signed-webhook', options: { executor: 'test', pollSeconds: 3600 } }];
    const { a, session } = await boot({ machines: lanes(1), jobSources });
    const made = await a.ui<{ generatedSecret: string }>('/ui/api/waiting-room/signal-webhooks', { source: 'alerts', action: 'make' }, { token: session });
    expect(made.status).toBe(200);
    const secret = made.body.generatedSecret;
    const deliver = (signedWith: string) => {
      const body = JSON.stringify({ id: 'alarm-1', title: 'Checkout errors', body: 'One call in twenty fails.' });
      return rawRequest(a.url, { method: 'POST', path: '/signals/webhook/alerts', body, headers: { 'content-type': 'application/json', 'x-hopper-signature-256': `sha256=${createHmac('sha256', signedWith).update(body).digest('hex')}` } });
    };
    expect((await deliver(secret)).status).toBe(202);
    expect((await deliver('not the secret')).status).toBe(401);

    expect((await keys(a, session)).find((k) => k.id === 'sw-alerts')).toMatchObject({ kind: 'signal-webhook', label: 'signed webhook alerts', live: true, createdAt: expect.any(String) });
    const h = await history(a, session, 'sw-alerts');
    expect(lines(h.body.uses)).toEqual(['/signals/webhook/alerts 401 refused', '/signals/webhook/alerts 202 allowed', 'signal_webhook.secret_made']);
    expect(h.body.uses[0].reason).toMatch(/signature does not hold/);
    expect((await history(a, session, 'sw-alerts', '?result=refused')).body.uses).toHaveLength(1);

    expect((await a.ui('/ui/api/waiting-room/signal-webhooks', { source: 'alerts', action: 'remove' }, { token: session })).status).toBe(200);
    const gone = await history(a, session, 'sw-alerts');
    expect(gone.body.credential).toMatchObject({ kind: 'signal-webhook', live: false });
    expect(gone.body.uses[0].action).toBe('signal_webhook.secret_removed');
    expectNoSecret(a, [secret]);
  });
});
