// The identity provider's token on a client target (issue #3149 part 6, design.md "The acting person on a machine"):
// a machine that trusts an identity provider (HOPPER_CLIENT_ACTING_PERSON_ISSUERS) checks, for a call a person makes,
// a token that provider signed, against the keys its discovery document names, and that it names the same person as the
// hopper's actor. node:crypto only on the client; jose signs here as an identity provider would. Real keys and real
// signatures; the provider's discovery and keys are a real HTTP server on loopback.
import { afterEach, describe, expect, it } from 'vitest';
import { generateKeyPairSync, type KeyObject } from 'node:crypto';
import { createServer, type Server } from 'node:http';
import { calculateJwkThumbprint, SignJWT } from 'jose';
import { actingOnMachine, createActingPersonSigner } from '../../src/auth/acting-person.ts';
import { actingPersonSettingOf, createActingPersonGate, parseAllowRules, type PublicJwk } from '../../src/client/acting-person.ts';
import { IDP_TOKEN_FIELD, checkIdpToken, namesActor, parseTrustedIssuers, readIssuerKeys, type IdpJwk } from '../../src/client/idp-token.ts';
import { createKeyOf } from '../../src/client/once.ts';

const KEY = 'k'.repeat(43);
const T0 = Date.parse('2026-12-03T10:00:00Z');
const ISSUER = 'https://idp.corp.example/realms/corp';
const AUDIENCE = 'hopper-machines';

interface Idp { privateKey: KeyObject; jwk: IdpJwk; alg: string }
async function idp(kind: 'rsa' | 'ec' | 'ed25519' = 'rsa'): Promise<Idp> {
  const { privateKey, publicKey } = kind === 'rsa' ? generateKeyPairSync('rsa', { modulusLength: 2048 })
    : kind === 'ec' ? generateKeyPairSync('ec', { namedCurve: 'P-256' }) : generateKeyPairSync('ed25519');
  const pub = publicKey.export({ format: 'jwk' }) as IdpJwk;
  const alg = kind === 'rsa' ? 'RS256' : kind === 'ec' ? 'ES256' : 'EdDSA';
  return { privateKey, alg, jwk: { ...pub, kid: await calculateJwkThumbprint(pub as never), alg, use: 'sig' } };
}

async function idpToken(k: Idp, claims: Record<string, unknown> = {}, o: { iss?: string; aud?: string | string[]; exp?: number; alg?: string; kid?: string } = {}): Promise<string> {
  const now = Math.floor(T0 / 1000);
  return new SignJWT({ email: 'alice@corp.example', email_verified: true, preferred_username: 'alice', ...claims })
    .setProtectedHeader({ alg: o.alg ?? k.alg, kid: o.kid ?? k.jwk.kid!, typ: 'JWT' })
    .setIssuer(o.iss ?? ISSUER).setAudience(o.aud ?? AUDIENCE).setSubject('f3a9c2')
    .setIssuedAt(now).setExpirationTime(o.exp ?? now + 300)
    .sign(k.privateKey);
}

const trusted = parseTrustedIssuers(`${ISSUER} ${AUDIENCE}`);

describe('the trusted issuers', () => {
  it('reads each issuer and its audience; refuses one with no audience, or not on https', () => {
    expect(parseTrustedIssuers(undefined)).toEqual([]);
    expect(parseTrustedIssuers(` ${ISSUER} ${AUDIENCE} , http://127.0.0.1:8080/idp  local-aud`)).toEqual([
      { issuer: ISSUER, audience: AUDIENCE }, { issuer: 'http://127.0.0.1:8080/idp', audience: 'local-aud' },
    ]);
    expect(() => parseTrustedIssuers(ISSUER)).toThrow(/HOPPER_CLIENT_ACTING_PERSON_ISSUERS: .* write <issuer URL> <audience>/);
    expect(() => parseTrustedIssuers('http://idp.corp.example hopper')).toThrow(/https/);
    expect(() => parseTrustedIssuers('not a url hopper')).toThrow(/HOPPER_CLIENT_ACTING_PERSON_ISSUERS/);
  });
});

describe('an identity provider\'s token', () => {
  it('is taken when a trusted issuer signed it for its audience, with RS256, ES256 or EdDSA', async () => {
    for (const kind of ['rsa', 'ec', 'ed25519'] as const) {
      const k = await idp(kind);
      const c = checkIdpToken(await idpToken(k), trusted, () => [k.jwk], T0);
      expect(c).toEqual({ ok: true, idp: { iss: ISSUER, sub: 'f3a9c2', email: 'alice@corp.example', username: 'alice' } });
    }
  });

  it('is refused from an issuer not trusted, for another audience, after it expired, by a key not published, or with another algorithm', async () => {
    const k = await idp();
    const other = await idp();
    const keys = () => [k.jwk];
    expect(checkIdpToken(await idpToken(k, {}, { iss: 'https://evil.example' }), trusted, keys, T0)).toEqual({ ok: false, why: 'the identity provider token is issued by "https://evil.example", which this machine does not trust (HOPPER_CLIENT_ACTING_PERSON_ISSUERS)' });
    expect(checkIdpToken(await idpToken(k, {}, { aud: 'someone-else' }), trusted, keys, T0)).toMatchObject({ ok: false, why: expect.stringMatching(/for another audience/) });
    expect(checkIdpToken(await idpToken(k, {}, { exp: Math.floor(T0 / 1000) - 120 }), trusted, keys, T0)).toMatchObject({ ok: false, why: expect.stringMatching(/expired/) });
    expect(checkIdpToken(await idpToken(other), trusted, keys, T0)).toMatchObject({ ok: false, unknownKey: ISSUER });
    // Another key under the published id: the signature fails.
    expect(checkIdpToken(await idpToken(other, {}, { kid: k.jwk.kid! }), trusted, keys, T0)).toMatchObject({ ok: false, why: expect.stringMatching(/signature/) });
    // The header names HS256 over the RSA key's id: never a shared-secret check.
    const [, p, s] = (await idpToken(k)).split('.');
    const hs = `${Buffer.from(JSON.stringify({ alg: 'HS256', kid: k.jwk.kid })).toString('base64url')}.${p}.${s}`;
    expect(checkIdpToken(hs, trusted, keys, T0)).toMatchObject({ ok: false, why: expect.stringMatching(/HS256/) });
    const none = `${Buffer.from(JSON.stringify({ alg: 'none' })).toString('base64url')}.${p}.`;
    expect(checkIdpToken(none, trusted, keys, T0).ok).toBe(false);
    // An EC key named for an RSA algorithm.
    const ec = await idp('ec');
    const asRs = `${Buffer.from(JSON.stringify({ alg: 'RS256', kid: ec.jwk.kid })).toString('base64url')}.${p}.${s}`;
    expect(checkIdpToken(asRs, trusted, () => [ec.jwk], T0).ok).toBe(false);
    expect(checkIdpToken('not.a.jwt', trusted, keys, T0).ok).toBe(false);
    expect(checkIdpToken(42, trusted, keys, T0).ok).toBe(false);
  });

  it('names the actor by its verified email, its user name or its subject', () => {
    const p = { iss: ISSUER, sub: 'f3a9c2', email: 'Alice@corp.example', username: 'alice' };
    expect(namesActor(p, 'alice@corp.example')).toBe(true);
    expect(namesActor(p, 'ALICE')).toBe(true);
    expect(namesActor(p, 'f3a9c2')).toBe(true);
    expect(namesActor(p, 'eve@corp.example')).toBe(false);
  });

  it('gives no email the provider did not verify', async () => {
    const k = await idp();
    const c = checkIdpToken(await idpToken(k, { email_verified: false }), trusted, () => [k.jwk], T0);
    expect(c).toEqual({ ok: true, idp: { iss: ISSUER, sub: 'f3a9c2', username: 'alice' } });
  });
});

describe('the issuer\'s keys', () => {
  let server: Server | undefined;
  afterEach(async () => { await new Promise((r) => (server ? server.close(r) : r(undefined))); server = undefined; });

  it('are read from the jwks_uri of its discovery document; one that names another issuer is refused', async () => {
    const k = await idp();
    let claimed = '';
    server = createServer((req, res) => {
      res.setHeader('content-type', 'application/json');
      if (req.url === '/idp/.well-known/openid-configuration') res.end(JSON.stringify({ issuer: claimed, jwks_uri: `${base}/idp/keys` }));
      else if (req.url === '/idp/keys') res.end(JSON.stringify({ keys: [k.jwk, { kty: 'oct', k: 'c2VjcmV0' }] }));
      else { res.statusCode = 404; res.end('{}'); }
    });
    await new Promise<void>((r) => server!.listen(0, '127.0.0.1', r));
    const base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
    claimed = `${base}/idp`;
    const keys = await readIssuerKeys(`${base}/idp`);
    expect(keys.map((x) => x.kid)).toEqual([k.jwk.kid]);
    claimed = 'https://evil.example';
    await expect(readIssuerKeys(`${base}/idp`)).rejects.toThrow(/names another issuer/);
  });
});

describe('the machine\'s gate with trusted issuers', () => {
  function signer() {
    const kept = new Map<string, string>();
    return createActingPersonSigner({
      secrets: { open: (n) => kept.get(n), keep: (n, v) => { kept.set(n, v); return { ok: true as const }; } },
      instanceId: () => 'inst-1', clock: { now: () => new Date(T0) }, logger: { warn: () => undefined },
    });
  }
  const person = { user: 'ada', name: 'Ada', email: 'ada@corp.example' };

  async function gate(mode: 'log' | 'required', allow = '') {
    const s = signer();
    const k = await idp();
    const lines: string[] = [];
    let idpReads = 0;
    let published = [k.jwk];
    const clock = { ms: T0 };
    const g = createActingPersonGate({
      mode, allow: parseAllowRules(allow), machineKey: KEY, log: (l) => lines.push(l), now: () => clock.ms,
      readKeys: async () => (await s.jwks()).keys as PublicJwk[],
      issuers: trusted, readIssuerKeys: async (iss) => { idpReads++; expect(iss).toBe(ISSUER); return published; },
    });
    const call = async (o: { actor?: string; idp?: string | null } = {}) => {
      const token = o.actor ? await actingOnMachine({ person: o.actor, via: 'ui', realm: 'corp-okta' }, () => s.token(KEY, person)) : await s.token(KEY, person);
      const idpField = o.idp === null ? {} : { [IDP_TOKEN_FIELD]: o.idp ?? await idpToken(k) };
      return JSON.stringify({ args: ['pane', 'read'], timeoutMs: 1000, actingPerson: token, ...idpField });
    };
    return { g, lines, call, k, clock, reads: () => idpReads, publish: (keys: IdpJwk[]) => { published = keys; } };
  }

  it('required: a person\'s call runs only with a trusted provider\'s token that names the same person, and the log names the provider', async () => {
    const { g, lines, call } = await gate('required');
    expect(await g('/herdr', await call({ actor: 'alice@corp.example' }))).toBeUndefined();
    expect(lines.at(-1)).toMatch(/^hopper-client: acting person alice@corp\.example via ui, realm corp-okta, identity provider https:\/\/idp\.corp\.example\/realms\/corp, for ada <ada@corp\.example> \(Ada\) on \/herdr, issuer urn:hopper:instance:inst-1, token [0-9a-f-]{36}$/);
    expect(await g('/herdr', await call({ actor: 'alice@corp.example', idp: null })))
      .toBe('refused: alice@corp.example acts with no identity provider token: this machine trusts 1 issuer (HOPPER_CLIENT_ACTING_PERSON_ISSUERS)');
    expect(await g('/herdr', await call({ actor: 'eve@corp.example' })))
      .toBe('refused: the identity provider token names alice@corp.example, not the actor eve@corp.example');
    // A job's own call names no actor: the hopper's token alone is enough.
    expect(await g('/herdr', await call({ idp: null }))).toBeUndefined();
  });

  it('reads the issuer\'s keys once, and again for a key it does not know', async () => {
    const { g, call, reads, publish, clock } = await gate('required');
    expect(await g('/herdr', await call({ actor: 'alice@corp.example' }))).toBeUndefined();
    expect(await g('/herdr', await call({ actor: 'alice@corp.example' }))).toBeUndefined();
    expect(reads()).toBe(1);
    // The provider rotated its key: the gate reads the keys again, at most once a minute.
    clock.ms += 61_000;
    const next = await idp('ec');
    publish([next.jwk]);
    expect(await g('/herdr', await call({ actor: 'alice@corp.example', idp: await idpToken(next) }))).toBeUndefined();
    expect(reads()).toBe(2);
  });

  it('the allow rules still judge the actor', async () => {
    const { g, call } = await gate('required', 'actor:*@ops.example');
    expect(await g('/herdr', await call({ actor: 'alice@corp.example' }))).toBe('refused: alice@corp.example is not allowed on this machine (HOPPER_CLIENT_ACTING_PERSON_ALLOW)');
  });

  it('log: lets the call through, and says what it would refuse', async () => {
    const { g, lines, call } = await gate('log');
    expect(await g('/herdr', await call({ actor: 'alice@corp.example', idp: null }))).toBeUndefined();
    expect(lines.at(-1)).toBe('hopper-client: would refuse /herdr: alice@corp.example acts with no identity provider token: this machine trusts 1 issuer (HOPPER_CLIENT_ACTING_PERSON_ISSUERS)');
  });
});

describe('the client says how many issuers it trusts', () => {
  it('as a whole count beside the mode and the rules; a count not whole is dropped', () => {
    expect(actingPersonSettingOf({ mode: 'required', rules: 1, issuers: 2 })).toEqual({ mode: 'required', rules: 1, issuers: 2 });
    expect(actingPersonSettingOf({ mode: 'required', rules: 1, issuers: 1.5 })).toEqual({ mode: 'required', rules: 1 });
    expect(actingPersonSettingOf({ mode: 'required', rules: 1 })).toEqual({ mode: 'required', rules: 1 });
  });
});

describe('a create sent again with a new identity provider token', () => {
  it('is the same create', () => {
    const call = { args: ['tab', 'create', '--workspace', 'w', '--label', 'jh-a'], timeoutMs: 1000 };
    expect(createKeyOf('/herdr', JSON.stringify({ ...call, [IDP_TOKEN_FIELD]: 'a.b.c' }))).toBe(createKeyOf('/herdr', JSON.stringify(call)));
  });
});
