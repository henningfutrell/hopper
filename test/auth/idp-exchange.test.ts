// The hopper's end of path 2 of the acting person on a machine (issue #3149 part 7, design.md "The acting person on a
// machine"): an OIDC realm with its token exchange on keeps the person's refresh token at sign-in, and exchanges it at
// the issuer (RFC 8693) for a token for the realm's audience, which the client's own check (src/client/idp-token.ts)
// takes. The issuer is a real HTTP server on loopback with real keys; the vault's system scope is a map at its seam.
import { afterEach, describe, expect, it } from 'vitest';
import { actingOnMachine } from '../../src/auth/acting-person.ts';
import { loadSignInConfig, type OidcRealmConfig } from '../../src/auth/config.ts';
import { createIdpTokens, idpRefreshSecret } from '../../src/auth/idp-tokens.ts';
import { createOidcRealm, TOKEN_EXCHANGE_GRANT } from '../../src/auth/oidc.ts';
import type { RedirectRealm } from '../../src/auth/realm.ts';
import { checkIdpToken, type IdpJwk } from '../../src/client/idp-token.ts';
import { startTestIssuer, type TestIssuer } from '../support/oidc-issuer.ts';

const CLIENT = 'hopper';
const AUDIENCE = 'hopper-machines';
const REDIRECT = 'http://localhost:1/ui/auth/corp/callback';
let issuer: TestIssuer | undefined;
afterEach(async () => { await issuer?.stop(); issuer = undefined; });

function realmOf(t: TestIssuer, exchange = true): RedirectRealm {
  const c: OidcRealmConfig = {
    name: 'corp', label: 'Corp SSO', type: 'oidc', enabled: true, issuer: t.issuer, clientId: CLIENT, scopes: ['openid', 'email'],
    claims: { email: 'email', username: 'preferred_username', name: 'name', groups: 'groups' }, trustUnverifiedEmail: false, roles: {},
    ...(exchange ? { tokenExchange: { audience: AUDIENCE, requestedTokenType: 'urn:ietf:params:oauth:token-type:access_token' } } : {}),
  };
  return createOidcRealm(c, REDIRECT);
}

async function signIn(realm: RedirectRealm) {
  const { url, secrets } = await realm.start('flow-1');
  const atIssuer = await fetch(url, { redirect: 'manual' });
  return { asked: new URL(url), out: await realm.finish({ url: new URL(atIssuer.headers.get('location')!) }, secrets) };
}

/** The vault's system scope, as a map at its seam. */
function secretsOf() {
  const kept = new Map<string, string>();
  const dropped: string[] = [];
  return {
    kept, dropped,
    secrets: {
      open: (n: string) => kept.get(n),
      keep: (n: string, v: string) => { kept.set(n, v); return { ok: true as const }; },
      drop: (n: string) => { dropped.push(n); return kept.delete(n); },
    },
  };
}

const machineCheck = (t: TestIssuer, token: string | undefined) =>
  checkIdpToken(token, [{ issuer: t.issuer, audience: AUDIENCE }], () => t.published.map((k) => k.jwk as IdpJwk), Date.now());

describe('the token exchange of an OIDC realm', () => {
  it('reads from the sign-in config; off unless the realm names an audience; the token type defaults to an access token', () => {
    const base = { name: 'corp', label: 'Corp', type: 'oidc', issuer: 'https://idp.corp.example', clientId: 'hopper' };
    const realm = (r: Record<string, unknown>) => loadSignInConfig({ version: 1, realms: [{ ...base, ...r }] }).realms[0] as OidcRealmConfig;
    expect(realm({}).tokenExchange).toBeUndefined();
    expect(realm({ tokenExchange: { audience: AUDIENCE } }).tokenExchange).toEqual({ audience: AUDIENCE, requestedTokenType: 'urn:ietf:params:oauth:token-type:access_token' });
    expect(realm({ tokenExchange: { audience: AUDIENCE, requestedTokenType: 'urn:ietf:params:oauth:token-type:jwt' } }).tokenExchange?.requestedTokenType).toBe('urn:ietf:params:oauth:token-type:jwt');
    expect(() => realm({ tokenExchange: { audience: '' } })).toThrow();
    expect(() => realm({ tokenExchange: { audience: AUDIENCE, requestedTokenType: 'jwt' } })).toThrow(/token type URN/);
  });

  it('on: the sign-in asks for offline access and answers the refresh token; off: no refresh token', async () => {
    issuer = await startTestIssuer(CLIENT);
    const on = await signIn(realmOf(issuer));
    expect(on.asked.searchParams.get('scope')).toBe('openid email offline_access');
    expect(on.out.who).toMatchObject({ realm: 'corp', subject: 'ada-1', email: 'ada@example.com' });
    expect(on.out.refreshToken).toMatch(/^[0-9a-f]{32}$/);
    const off = await signIn(realmOf(issuer, false));
    expect(off.asked.searchParams.get('scope')).toBe('openid email');
    expect(off.out.refreshToken).toBeUndefined();
    expect(realmOf(issuer, false).exchange).toBeUndefined();
  });

  it('exchanges the refresh token for a token for the audience, which a machine that trusts the issuer takes', async () => {
    issuer = await startTestIssuer(CLIENT);
    const realm = realmOf(issuer);
    const { out } = await signIn(realm);
    const x = await realm.exchange!(out.refreshToken!);
    expect(machineCheck(issuer, x.token)).toEqual({ ok: true, idp: { iss: issuer.issuer, sub: 'ada-1', email: 'ada@example.com' } });
    expect(x.expiresAt).toBeGreaterThan(Date.now() + 200_000);
    // The issuer rotated the refresh token: the new one is answered, and the old one is spent.
    expect(x.refreshToken).toMatch(/^[0-9a-f]{32}$/);
    expect(x.refreshToken).not.toBe(out.refreshToken);
    const exchange = issuer.grants.find((g) => g.grantType === TOKEN_EXCHANGE_GRANT)!;
    expect(exchange.form).toMatchObject({ audience: AUDIENCE, subject_token_type: 'urn:ietf:params:oauth:token-type:access_token', requested_token_type: 'urn:ietf:params:oauth:token-type:access_token' });
    await expect(realm.exchange!(out.refreshToken!)).rejects.toThrow(/refresh: .*invalid_grant/);
  });
});

describe('the identity provider token of a person\'s call', () => {
  const ACTOR = { person: 'ada@example.com', via: 'ui' as const, realm: 'corp' };

  it('is exchanged once and held until a minute before it expires; a rotated refresh token is kept; a job\'s own call gets none', async () => {
    issuer = await startTestIssuer(CLIENT);
    const realm = realmOf(issuer);
    const { out } = await signIn(realm);
    const v = secretsOf();
    let now = Date.now();
    const tokens = createIdpTokens({ secrets: v.secrets, exchange: async (r, rt) => (r === 'corp' ? realm.exchange!(rt) : undefined), clock: { now: () => new Date(now) }, logger: { warn: () => undefined } });
    tokens.keep('corp', ACTOR.person, out.refreshToken!);
    const name = idpRefreshSecret('corp', ACTOR.person);
    expect(name).toMatch(/^idp-refresh\.corp\.[0-9a-f]{32}$/);
    expect(name).not.toContain('ada');
    expect(v.kept.get(name)).toBe(out.refreshToken);

    expect(await tokens.token()).toBeUndefined();
    // Two calls at once wait for one exchange.
    const [a, b] = await actingOnMachine(ACTOR, () => Promise.all([tokens.token(), tokens.token()]));
    expect(a).toBe(b);
    expect(machineCheck(issuer, a).ok).toBe(true);
    const exchanges = () => issuer!.grants.filter((g) => g.grantType === TOKEN_EXCHANGE_GRANT).length;
    expect(exchanges()).toBe(1);
    expect(v.kept.get(name)).not.toBe(out.refreshToken);
    expect(await actingOnMachine(ACTOR, () => tokens.token())).toBe(a);
    expect(exchanges()).toBe(1);
    // A minute before it expires (300 s), it is exchanged again with the rotated refresh token.
    now += 241_000;
    const c = await actingOnMachine(ACTOR, () => tokens.token());
    expect(exchanges()).toBe(2);
    expect(machineCheck(issuer, c).ok).toBe(true);
  });

  it('none for a person with no refresh token kept, or a realm with no token exchange', async () => {
    const v = secretsOf();
    let asked = 0;
    const tokens = createIdpTokens({ secrets: v.secrets, exchange: async () => { asked++; return undefined; }, clock: { now: () => new Date() }, logger: { warn: () => undefined } });
    expect(await actingOnMachine(ACTOR, () => tokens.token())).toBeUndefined();
    expect(asked).toBe(0);
    tokens.keep('corp', ACTOR.person, 'r1');
    expect(await actingOnMachine(ACTOR, () => tokens.token())).toBeUndefined();
    expect(asked).toBe(1);
    expect(await actingOnMachine({ person: ACTOR.person, via: 'ui' }, () => tokens.token())).toBeUndefined();
  });

  it('a refresh token the issuer refuses is removed, and said once; another failure keeps it', async () => {
    issuer = await startTestIssuer(CLIENT);
    const realm = realmOf(issuer);
    const { out } = await signIn(realm);
    const v = secretsOf();
    const warned: string[] = [];
    const tokens = createIdpTokens({ secrets: v.secrets, exchange: (_r, rt) => realm.exchange!(rt), clock: { now: () => new Date() }, logger: { warn: (l) => warned.push(l) } });
    tokens.keep('corp', ACTOR.person, out.refreshToken!);
    issuer.refreshTokens.clear(); // revoked at the issuer
    expect(await actingOnMachine(ACTOR, () => tokens.token())).toBeUndefined();
    expect(v.dropped).toEqual([idpRefreshSecret('corp', ACTOR.person)]);
    expect(warned).toEqual(['hopper: no identity provider token for a call through realm corp: the identity provider refused the refresh token: it is removed, and a new sign-in keeps a new one']);
    expect(await actingOnMachine(ACTOR, () => tokens.token())).toBeUndefined();
    expect(warned).toHaveLength(1);

    const failing = createIdpTokens({ secrets: v.secrets, exchange: async () => { throw new Error('token exchange: unreachable'); }, clock: { now: () => new Date() }, logger: { warn: (l) => warned.push(l) } });
    failing.keep('corp', ACTOR.person, 'r2');
    expect(await actingOnMachine(ACTOR, () => failing.token())).toBeUndefined();
    expect(v.kept.get(idpRefreshSecret('corp', ACTOR.person))).toBe('r2');
    expect(warned.at(-1)).toBe('hopper: no identity provider token for a call through realm corp: token exchange: unreachable');
  });
});
