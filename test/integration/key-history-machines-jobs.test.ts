// Issue #3407 part 3: the key history of a client target's machine key and of a job's proxy token. Each is listed beside
// the grants and tokens with its owner, when it was made, and when and from where it was last used; each request made with
// it is an entry, a refused one too; one that no longer lives keeps its history; a forged job token is recorded nowhere; no
// entry holds the key, the token or its full hash. Real daemon, real HTTP server, real database.
//
// Feature: the key history of machine keys and jobs' proxy tokens
//   Scenario: a job's requests with its proxy token, a refused one, and a try once the job ended
//   Scenario: a machine's join, a refused dial-in, its leave, and a leave once the machine is removed
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { joinHopper, readLink } from '../../src/client/join.ts';
import { leaveHopper } from '../../src/client/leave.ts';
import { CONNECT_PATH, LINK_PROTOCOL, MACHINE_KEY_HEADER, USER_HEADER, linkToken, mintLinkKey } from '../../src/client/link.ts';
import { signConnect } from '../../src/client/signature.ts';
import { proxyToken } from '../../src/github-proxy/token.ts';
import { openDb } from '../../src/store/db.ts';
import { startTestApp, tempDbPath, type TestApp } from '../support/app.ts';
import { databaseUrlFor } from '../support/database.ts';
import { rawRequest, rawUpgrade } from '../support/http.ts';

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
  t = await startTestApp({ dbPath: db.dbPath, ...(plugins ? { plugins } : {}) });
  return { a: t, session: await t.login() };
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- tests read loose JSON
type Answer = { status: number; body: any; text: string };
const parsed = (r: { status: number; text: string }): Answer => ({ status: r.status, text: r.text, body: r.text ? JSON.parse(r.text) : undefined });
const history = async (a: TestApp, session: string, id: string): Promise<Answer> =>
  parsed(await rawRequest(a.url, { method: 'GET', path: `/api/api-tokens/${encodeURIComponent(id)}/usage`, headers: { 'x-hopper-session': session } }));
const keys = async (a: TestApp, session: string): Promise<{ id: string; kind: string; [k: string]: unknown }[]> =>
  parsed(await rawRequest(a.url, { method: 'GET', path: '/api/api-tokens', headers: { 'x-hopper-session': session } })).body.keys;
const sha = (s: string): string => createHash('sha256').update(s, 'utf8').digest('hex');
type Use = { kind: string; action?: string; path?: string; status?: number; outcome: string; reason?: string };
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

describe('the key history of machine keys and jobs\' proxy tokens (issue #3407 part 3)', () => {
  it('records a job\'s requests with its proxy token, a refused one, and a try once its job ended; never a forged token', async () => {
    const { a, session } = await boot();
    const linkKey = a.user().store.settings.getLinkKey()!.privateKey, userId = a.user().user.id;
    const job = await a.pull({ op: 'sleep', ms: 60000 });
    await a.waitForStatus(job.id, 'running', 10000);
    const token = proxyToken(linkKey, userId, job.id), id = `jp-${job.id}`;
    expect((await fetch(`${a.url}/job/topology`, { headers: { authorization: `Bearer ${token}` } })).status).toBe(200);
    const heavy = await fetch(`${a.url}/job/heavy`, { method: 'POST', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' }, body: JSON.stringify({ op: 'nothing' }) });
    expect(heavy.status).toBe(400);
    // A forged token of the same job: refused, and written into nobody's history.
    const forged = `${token.split('.').slice(0, 2).join('.')}.${'A'.repeat(43)}`;
    expect((await fetch(`${a.url}/job/topology`, { headers: { authorization: `Bearer ${forged}` } })).status).toBe(401);

    expect((await keys(a, session)).find((k) => k.id === id)).toMatchObject({
      kind: 'job-proxy-token', label: `job ${job.id}`, userId, live: true, createdAt: expect.any(String), lastUsedFrom: expect.stringMatching(/127\.0\.0\.1/),
    });
    const h = await history(a, session, id);
    expect(h.status, h.text).toBe(200);
    expect(lines(h.body.uses)).toEqual(['/job/heavy 400 refused', '/job/topology 200 allowed']);
    expect(h.body.uses[0].reason).toMatch(/op/);

    // A job that ended: its token opens nothing, the try is recorded, and the history names it by its job.
    const short = await a.pull({ op: 'sleep', ms: 200 });
    await a.waitForStatus(short.id, 'finished', 10000);
    const ended = proxyToken(linkKey, userId, short.id);
    expect((await fetch(`${a.url}/job/topology`, { headers: { authorization: `Bearer ${ended}` } })).status).toBe(401);
    expect((await keys(a, session)).some((k) => k.id === `jp-${short.id}`)).toBe(false);
    const gone = await history(a, session, `jp-${short.id}`);
    expect(gone.body.credential).toMatchObject({ id: `jp-${short.id}`, kind: 'job-proxy-token', live: false, createdAt: expect.any(String) });
    expect(lines(gone.body.uses)).toEqual(['/job/topology 401 refused']);
    expect(gone.body.uses[0].reason).toMatch(/not at work/);
    expectNoSecret(a, [token, ended, token.split('.')[2]!]);
  });

  it('records a machine\'s join, a refused dial-in, its leave, and a leave once the machine is removed', async () => {
    const { a, session } = await boot({ executors: [{ name: 'test', plugin: 'test' }], machines: [], machineDefaults: { lanes: 1, executors: ['test'] } });
    const dir = mkdtempSync(join(tmpdir(), 'hopper-key-history-'));
    cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
    const code = (await a.ui<{ code: string }>('/ui/api/machines/join', {}, { token: session })).body.code;
    const link = await joinHopper({ line: `${a.url}#${code}`, name: 'studio', dir });
    const id = `mk-${sha(link.key).slice(0, 16)}`;
    const clientToken = linkToken(readFileSync(join(dir, 'link-key.pem'), 'utf8'), readLink(dir).hopperKey);

    const forged = await rawUpgrade(a.url, CONNECT_PATH, {
      upgrade: LINK_PROTOCOL, [USER_HEADER]: link.user, [MACHINE_KEY_HEADER]: link.key,
      'x-hopper-signature': signConnect(linkToken(mintLinkKey().privateKey, link.hopperKey), link.user, link.key),
    });
    expect(forged.status).toBe(401);
    await leaveHopper({ url: a.url, user: link.user, key: link.key, token: () => clientToken })();

    expect((await keys(a, session)).find((k) => k.id === id)).toMatchObject({ kind: 'machine-key', label: 'machine studio', live: true, createdAt: expect.any(String), lastUsedAt: expect.any(String) });
    const h = await history(a, session, id);
    expect(h.status, h.text).toBe(200);
    expect(lines(h.body.uses)).toEqual(['/client/leave 200 allowed', '/client/connect 401 refused', 'machine_key.joined']);
    expect(h.body.uses[1].reason).toMatch(/refused/);
    expect(h.body.uses[2].reason).toBe('with a join code');

    // Removed: its next leave is refused, recorded under the user whose history names the key, and the history stays.
    const version = (await a.api('GET', '/api/machines/config')).body.version as string;
    expect((await a.ui('/ui/api/plugins', { action: 'remove', role: 'machine-source', name: 'studio', version }, { token: session })).status).toBe(200);
    await expect(leaveHopper({ url: a.url, user: link.user, key: link.key, token: () => clientToken })()).rejects.toThrow(/401/);
    expect((await keys(a, session)).some((k) => k.id === id)).toBe(false);
    const gone = await history(a, session, id);
    expect(gone.body.credential).toMatchObject({ id, kind: 'machine-key', live: false, createdAt: h.body.uses[2].at });
    expect(lines(gone.body.uses)[0]).toBe('/client/leave 401 refused');
    expectNoSecret(a, [clientToken, readFileSync(join(dir, 'link-key.pem'), 'utf8')]);
  });
});
