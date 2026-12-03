// The acting person on a client target (issue #3149, design.md "The acting person on a machine"), end to end: the
// hopper's end puts a token it signed in each `/herdr` and `/turn` call on a real link; the real client checks it
// against the keys the hopper publishes at /.well-known/jwks.json (a real Fastify route) and lets the call run, or
// refuses it as its own setting says. herdr is the fake binary; the vault is a map at its seam.
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { chmodSync, mkdtempSync, rmSync } from 'node:fs';
import { createServer, type Server, type Socket } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { connect } from 'node:net';
import type { Duplex } from 'node:stream';
import { fileURLToPath } from 'node:url';
import Fastify, { type FastifyInstance } from 'fastify';
import { actingOnMachine, createActingPersonSigner, type ActingPersonSigner } from '../../src/auth/acting-person.ts';
import { createActingPersonGate, parseAllowRules, readHopperKeys, type ActingPersonMode } from '../../src/client/acting-person.ts';
import { startClient, type Client } from '../../src/client/server.ts';
import { mintToken } from '../../src/client/signature.ts';
import { clientHerdr, clientRunningRelease, clientTurn, type ClientTransport } from '../../src/executors/client.ts';
import { actingPersonKeyRoutes } from '../../src/http/acting-person-keys.ts';
import { createIdpTokens } from '../../src/auth/idp-tokens.ts';
import { createOidcRealm } from '../../src/auth/oidc.ts';
import { readIssuerKeys, type TrustedIssuer } from '../../src/client/idp-token.ts';
import { testInstallDir } from '../support/client.ts';
import { startTestIssuer } from '../support/oidc-issuer.ts';
import { waitFor } from '../support/wait.ts';

const HERDR = fileURLToPath(new URL('../herdr/fake-herdr-bin.mjs', import.meta.url));
chmodSync(HERDR, 0o755);
const TOKEN = mintToken();
const MACHINE_KEY = 'm'.repeat(43);

const listen = async (s: Server): Promise<number> => {
  await new Promise<void>((r) => s.listen(0, '127.0.0.1', r));
  return (s.address() as { port: number }).port;
};

interface Rig { transport: ClientTransport; lines: string[]; app: FastifyInstance; stop(): Promise<void> }

function signerOf(): ActingPersonSigner {
  const kept = new Map<string, string>();
  return createActingPersonSigner({
    secrets: { open: (n) => kept.get(n), keep: (n, v) => { kept.set(n, v); return { ok: true }; } },
    instanceId: () => 'inst-1', clock: { now: () => new Date() }, logger: { warn: () => undefined },
  });
}

async function rig(o: { mode: Exclude<ActingPersonMode, 'off'>; allow?: string; machineKey?: string; signer?: ActingPersonSigner | false; issuers?: TrustedIssuer[]; actingIdp?: () => Promise<string | undefined> }): Promise<Rig> {
  const signer = o.signer === false ? undefined : o.signer ?? signerOf();
  const app = Fastify();
  actingPersonKeyRoutes(app, { jwks: signer ? () => signer.jwks() : async () => ({ keys: [] }) });
  const url = await app.listen({ port: 0, host: '127.0.0.1' });
  let link: Socket | undefined;
  const hopper = createServer((s) => { link?.destroy(); link = s; });
  const port = await listen(hopper);
  const dial = (): Promise<Duplex> => new Promise((resolve, reject) => {
    const s = connect(port, '127.0.0.1');
    s.once('connect', () => resolve(s));
    s.once('error', reject);
  });
  const lines: string[] = [];
  const client: Client = startClient({
    token: () => TOKEN, herdrBin: HERDR, session: 'hopper', installDir: testInstallDir(), backoffMs: [20], dial, log: (l) => lines.push(l),
    actingPerson: createActingPersonGate({ mode: o.mode, allow: parseAllowRules(o.allow), machineKey: MACHINE_KEY, readKeys: readHopperKeys(url), log: (l) => lines.push(l), ...(o.issuers ? { issuers: o.issuers, readIssuerKeys } : {}) }),
    actingPersonSetting: { mode: o.mode, rules: parseAllowRules(o.allow).length },
  });
  await waitFor(() => link, { timeoutMs: 5000, what: 'the client to dial in' });
  const transport: ClientTransport = {
    machine: 'studio', link: () => link, token: () => TOKEN,
    ...(signer ? { acting: () => signer.token(o.machineKey ?? MACHINE_KEY, { user: 'ada', name: 'Ada', email: 'ada@corp.example' }) } : {}),
    ...(o.actingIdp ? { actingIdp: o.actingIdp } : {}),
  };
  return {
    transport, lines, app,
    async stop() {
      await client.stop();
      link?.destroy();
      await new Promise((r) => hopper.close(r));
      await app.close();
    },
  };
}

let r: Rig | undefined;
// One directory for the fake herdr's calls, for the whole file: the client reads the environment at each call.
const dir = mkdtempSync(join(tmpdir(), 'jh-acting-'));
beforeAll(() => { process.env.FAKE_HERDR_DIR = dir; });
afterEach(async () => {
  await r?.stop();
  r = undefined;
});
afterAll(() => {
  delete process.env.FAKE_HERDR_DIR;
  rmSync(dir, { recursive: true, force: true });
});

describe('the acting person on a client target', () => {
  it('required: a herdr call and a turn the hopper signed for this machine run, and the machine logs who acted', async () => {

    r = await rig({ mode: 'required', allow: 'email:*@corp.example' });
    expect((await clientHerdr(r.transport, ['pane', 'list'], 5000)).code).toBe(0);
    expect((await clientTurn(r.transport, 'echo hi', 5000, new AbortController().signal)).stdout).toBe('hi\n');
    expect(r.lines.filter((l) => l.startsWith('hopper-client: acting person ada <ada@corp.example> (Ada) on '))).toHaveLength(2);
  });

  it('required: a call with no token is refused (403), and so is a token for another machine or a person not allowed', async () => {

    r = await rig({ mode: 'required', signer: false });
    await expect(clientHerdr(r.transport, ['pane', 'list'], 5000)).rejects.toThrow('client studio: 403 {"error":"refused: no acting person token: this machine requires one (HOPPER_CLIENT_ACTING_PERSON=required)"}');
    await r.stop();
    r = await rig({ mode: 'required', machineKey: 'x'.repeat(43) });
    await expect(clientHerdr(r.transport, ['pane', 'list'], 5000)).rejects.toThrow('the acting person token is for another machine (aud)');
    await r.stop();
    r = await rig({ mode: 'required', allow: 'email:bob@corp.example' });
    await expect(clientTurn(r.transport, 'echo hi', 5000, new AbortController().signal)).rejects.toThrow('ada@corp.example is not allowed on this machine');
    expect(r.lines).toContain('hopper-client: refused /turn: ada@corp.example is not allowed on this machine (HOPPER_CLIENT_ACTING_PERSON_ALLOW)');
  });

  it('required: a call made for the person who attached a terminal names them, and the machine judges and logs them (issue #3149 part 2)', async () => {

    r = await rig({ mode: 'required', allow: 'sub:ada, actor:*@corp.example' });
    const t = r.transport;
    expect((await actingOnMachine({ person: 'alice@corp.example', via: 'ui' }, () => clientHerdr(t, ['pane', 'list'], 5000))).code).toBe(0);
    expect(r.lines.some((l) => l.startsWith('hopper-client: acting person alice@corp.example via ui, for ada <ada@corp.example> (Ada) on /herdr'))).toBe(true);
    await expect(actingOnMachine({ person: 'eve@evil.example', via: 'api' }, () => clientHerdr(t, ['pane', 'list'], 5000))).rejects.toThrow('eve@evil.example is not allowed on this machine');
    // The job's own call names no actor: the user rule lets it run.
    expect((await clientHerdr(t, ['pane', 'list'], 5000)).code).toBe(0);
  });

  it('trusted issuers: a person\'s call carries their identity provider\'s token, exchanged by the hopper, and runs; without one it is refused (issue #3149 part 7)', async () => {
    const idp = await startTestIssuer('hopper');
    try {
      const realm = createOidcRealm({
        name: 'corp', label: 'Corp SSO', type: 'oidc', enabled: true, issuer: idp.issuer, clientId: 'hopper', scopes: ['openid', 'email'],
        claims: { email: 'email', username: 'preferred_username', name: 'name', groups: 'groups' }, trustUnverifiedEmail: false, roles: {},
        tokenExchange: { audience: 'hopper-machines', requestedTokenType: 'urn:ietf:params:oauth:token-type:access_token' },
      }, 'http://localhost:1/ui/auth/corp/callback');
      const { url, secrets } = await realm.start('flow-1');
      const back = await fetch(url, { redirect: 'manual' });
      const { refreshToken } = await realm.finish({ url: new URL(back.headers.get('location')!) }, secrets);
      const kept = new Map<string, string>();
      const tokens = createIdpTokens({
        secrets: { open: (n) => kept.get(n), keep: (n, v) => { kept.set(n, v); return { ok: true }; }, drop: (n) => kept.delete(n) },
        exchange: (_r, rt) => realm.exchange!(rt), clock: { now: () => new Date() }, logger: { warn: () => undefined },
      });
      tokens.keep('corp', 'ada@example.com', refreshToken!);
      r = await rig({ mode: 'required', allow: 'sub:ada, actor:*@example.com', issuers: [{ issuer: idp.issuer, audience: 'hopper-machines' }], actingIdp: () => tokens.token() });
      const t = r.transport;
      expect((await actingOnMachine({ person: 'ada@example.com', via: 'ui', realm: 'corp' }, () => clientHerdr(t, ['pane', 'list'], 5000))).code).toBe(0);
      expect(r.lines.some((l) => l.startsWith('hopper-client: acting person ada@example.com via ui') && l.includes(`identity provider ${idp.issuer}`))).toBe(true);
      // Another person of the realm signed in before the token exchange was on: no refresh token is kept, so no token goes.
      await expect(actingOnMachine({ person: 'bob@example.com', via: 'ui', realm: 'corp' }, () => clientHerdr(t, ['pane', 'list'], 5000))).rejects.toThrow('bob@example.com acts with no identity provider token');
      // The job's own call names no actor, and needs none.
      expect((await clientHerdr(t, ['pane', 'list'], 5000)).code).toBe(0);
    } finally {
      await idp.stop();
    }
  });

  it('log: a call with no token still runs, and the machine says it would refuse it', async () => {

    r = await rig({ mode: 'log', signer: false });
    expect((await clientHerdr(r.transport, ['pane', 'list'], 5000)).code).toBe(0);
    expect(r.lines).toContain('hopper-client: would refuse /herdr: no acting person token: this machine asks for one (HOPPER_CLIENT_ACTING_PERSON=log)');
  });

  it('the client says its acting person mode and how many allow rules it has, and the hopper reads them (issue #3149 part 4)', async () => {

    r = await rig({ mode: 'required', allow: 'realm:corp-okta, group:ops' });
    expect((await clientRunningRelease(r.transport, [])).actingPerson).toEqual({ mode: 'required', rules: 2 });
  });

  it('the JWK set holds only public halves', async () => {

    r = await rig({ mode: 'log' });
    await clientHerdr(r.transport, ['pane', 'list'], 5000);
    const res = await r.app.inject({ method: 'GET', url: '/.well-known/jwks.json' });
    expect(res.statusCode).toBe(200);
    expect(res.headers['content-type']).toMatch(/^application\/jwk-set\+json/);
    const { keys } = res.json() as { keys: Record<string, unknown>[] };
    expect(keys).toHaveLength(1);
    expect(Object.keys(keys[0]!).sort()).toEqual(['alg', 'crv', 'kid', 'kty', 'use', 'x']);
  });
});
