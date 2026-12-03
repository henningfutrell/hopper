// OpenPubkey ssh for an OIDC realm (issue #3149 part 9, design.md "The acting person on a machine"): the sign-in's nonce
// commits to a key made for it, and the checked ID token with that key's signature is the person's PK token, in the
// compact form opkssh reads. The issuer is a real HTTP server on loopback with real keys.
import { compactVerify, createLocalJWKSet, importJWK, type JWK } from 'jose';
import { afterEach, describe, expect, it } from 'vitest';
import { loadSignInConfig, type OidcRealmConfig } from '../../src/auth/config.ts';
import { createOidcRealm } from '../../src/auth/oidc.ts';
import { canonicalJson, cicNonce, createCic, pkToken, pkTokenIssuedAt } from '../../src/auth/opkssh.ts';
import { startTestIssuer, type TestIssuer } from '../support/oidc-issuer.ts';

const CLIENT = 'hopper';
const REDIRECT = 'http://localhost:1/ui/auth/corp/callback';
let issuer: TestIssuer | undefined;
afterEach(async () => { await issuer?.stop(); issuer = undefined; });

const realmOf = (t: TestIssuer, opkssh: boolean) => createOidcRealm({
  name: 'corp', label: 'Corp SSO', type: 'oidc', enabled: true, issuer: t.issuer, clientId: CLIENT, scopes: ['openid', 'email'],
  claims: { email: 'email', username: 'preferred_username', name: 'name', groups: 'groups' }, trustUnverifiedEmail: false, roles: {},
  ...(opkssh ? { opkssh: true } : {}),
} satisfies OidcRealmConfig, REDIRECT);

/** The parts of a compact PK token: the payload, then each signature's protected header and signature. */
const partsOf = (pkt: string) => {
  const [payload, opHeader, opSignature, cicHeader, cicSignature, ...rest] = pkt.split(':');
  expect(rest).toEqual([]);
  return { payload: payload!, opHeader: opHeader!, opSignature: opSignature!, cicHeader: cicHeader!, cicSignature: cicSignature! };
};

describe('the client instance claims', () => {
  it('hash as OpenPubkey hashes them: SHA3-256 of the JSON with sorted keys, base64url', () => {
    // The header in another order, and the hash OpenPubkey v0.30's clientinstance.Claims.Hash gives for it.
    const header = '{"upk":{"y":"-NtqhwHWAy_9D_0eo0ByNIJMALwKeHpff_WeInF4cTc","x":"FxAQDFvQ4pFptmQFumCNPbk2SEGcI496CLb-zSas60w","kty":"EC","crv":"P-256","alg":"ES256"},"typ":"CIC","rz":"00112233445566778899aabbccddeeff00112233445566778899aabbccddeeff","alg":"ES256"}';
    expect(cicNonce(header)).toBe('w5SDEZmQJtS1UOH8eKiqPK7x0dRnQ9SkMuV9tHE7zZ4');
    expect(canonicalJson({ b: [1, { d: 'x', c: null }], a: true })).toBe('{"a":true,"b":[1,{"c":null,"d":"x"}]}');
  });

  it('name a fresh P-256 key with its alg, a random rz and typ CIC; each sign-in another', () => {
    const a = createCic(), b = createCic();
    const h = JSON.parse(a.header) as Record<string, unknown>;
    expect(Object.keys(h)).toEqual(['alg', 'rz', 'typ', 'upk']);
    expect(h).toMatchObject({ alg: 'ES256', typ: 'CIC', upk: { alg: 'ES256', crv: 'P-256', kty: 'EC' } });
    expect(h.rz).toMatch(/^[0-9a-f]{64}$/);
    expect(a.nonce).toBe(cicNonce(a.header));
    expect(a.privateKey).toMatch(/^-----BEGIN PRIVATE KEY-----/);
    expect(b.nonce).not.toBe(a.nonce);
  });
});

describe('the PK token of a sign-in', () => {
  it('refuses an ID token whose nonce is not the key\'s, and one that is no JWS', () => {
    const cic = createCic();
    const claims = Buffer.from(JSON.stringify({ nonce: 'another' })).toString('base64url');
    expect(() => pkToken(`e30.${claims}.c2ln`, cic)).toThrow(/nonce/);
    expect(() => pkToken('not-a-token', cic)).toThrow(/compact JWS/);
  });

  it('with OpenPubkey ssh on: the nonce the issuer is asked for names the key, and finish answers the PK token', async () => {
    issuer = await startTestIssuer(CLIENT);
    const realm = realmOf(issuer, true);
    const { url, secrets } = await realm.start('flow-1');
    expect(new URL(url).searchParams.get('nonce')).toBe(cicNonce(secrets.opksshCic!));
    const atIssuer = await fetch(url, { redirect: 'manual' });
    const out = await realm.finish({ url: new URL(atIssuer.headers.get('location')!) }, secrets);
    expect(out.who.email).toBe('ada@example.com');
    expect(out.opkssh?.privateKey).toBe(secrets.opksshKey);
    const p = partsOf(out.opkssh!.pkToken);
    // The issuer's signature over the ID token's own claims, as it signed them.
    const op = await compactVerify(`${p.opHeader}.${p.payload}.${p.opSignature}`, createLocalJWKSet({ keys: issuer.published.map((k) => k.jwk) }));
    const claims = JSON.parse(new TextDecoder().decode(op.payload)) as { nonce: string; aud: string; iat: number };
    expect(claims).toMatchObject({ aud: CLIENT, nonce: cicNonce(secrets.opksshCic!) });
    expect(pkTokenIssuedAt(out.opkssh!.pkToken)).toBe(claims.iat * 1000);
    // The key's signature over the same claims, its protected header the CIC itself.
    const cic = JSON.parse(Buffer.from(p.cicHeader, 'base64url').toString('utf8')) as { upk: JWK };
    expect(Buffer.from(p.cicHeader, 'base64url').toString('utf8')).toBe(secrets.opksshCic);
    const mine = await compactVerify(`${p.cicHeader}.${p.payload}.${p.cicSignature}`, await importJWK(cic.upk, 'ES256'));
    expect(mine.protectedHeader).toMatchObject({ alg: 'ES256', typ: 'CIC' });
  });

  it('off by default: a random nonce, no key kept and no PK token', async () => {
    issuer = await startTestIssuer(CLIENT);
    const realm = realmOf(issuer, false);
    const { url, secrets } = await realm.start('flow-1');
    expect(secrets.opksshKey).toBeUndefined();
    const atIssuer = await fetch(url, { redirect: 'manual' });
    expect((await realm.finish({ url: new URL(atIssuer.headers.get('location')!) }, secrets)).opkssh).toBeUndefined();
  });

  it('reads from the sign-in config: absent is off', () => {
    const base = { name: 'corp', label: 'Corp', type: 'oidc', issuer: 'https://idp.corp.example', clientId: 'hopper' };
    const realm = (r: Record<string, unknown>) => loadSignInConfig({ version: 1, realms: [{ ...base, ...r }] }).realms[0] as OidcRealmConfig;
    expect(realm({}).opkssh).toBeUndefined();
    expect(realm({ opkssh: true }).opkssh).toBe(true);
    expect(() => realm({ opkssh: 'yes' })).toThrow();
  });
});
