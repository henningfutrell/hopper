// The oidc realm: OpenID Connect (any compliant issuer: Google, Microsoft Entra, Okta, Auth0, Keycloak, …) through
// openid-client: discovery, authorization code with PKCE, state and nonce, ID token validation,
// then userinfo for the claims the ID token left out. The ID token's signature is checked against the
// issuer's published keys (its JWKS, issue #1380) as well as its `iss`, `aud`, `exp` and `nonce`: openid-client
// leaves the signature unchecked for a token it got straight from the token endpoint unless told to. Its JWKS
// cache reads the keys again for a key id it does not know (at most once a minute) and at the latest five
// minutes after the last read, so a rotated key needs no person and a removed key stops working.
//
// Its token exchange (issue #3149 part 7, design.md "The acting person on a machine"), an opt-in: the sign-in asks for
// `offline_access` too and keeps the refresh token the issuer gives; `exchange` uses it for a fresh access token (the
// refresh grant) and exchanges that (RFC 8693, `subject_token`) for a token for the configured audience — the token a
// client target that trusts the issuer checks. A rotated refresh token is answered so it is kept in place of the old one.
//
// Its OpenPubkey ssh (issue #3149 part 9), an opt-in: the sign-in's nonce commits to a key made for it (opkssh.ts), and
// `finish` answers the PK token of the checked ID token with that key.
import * as client from 'openid-client';
import { decodeJwt } from 'jose';
import type { OidcRealmConfig } from './config.ts';
import { createCic, pkToken } from './opkssh.ts';
import { claimsIdentity, isLoopbackHttp, type ExchangedToken, type RedirectRealm } from './realm.ts';

/** The grant type of a token exchange (RFC 8693 2.1). */
export const TOKEN_EXCHANGE_GRANT = 'urn:ietf:params:oauth:grant-type:token-exchange';
const ACCESS_TOKEN_TYPE = 'urn:ietf:params:oauth:token-type:access_token';
/** How long an exchanged token is taken to live when the issuer says neither `expires_in` nor `exp`. */
const EXCHANGED_DEFAULT_S = 60;

export function createOidcRealm(c: OidcRealmConfig, redirectUri: string): RedirectRealm {
  let discovered: Promise<client.Configuration> | undefined;
  // Discovered on first use, not at boot: an unreachable issuer must not stop the daemon. A failure is retried next time.
  const config = (): Promise<client.Configuration> => {
    discovered ??= client.discovery(new URL(c.issuer), c.clientId, c.clientSecret === undefined ? undefined : { client_secret: c.clientSecret },
      c.clientSecret === undefined ? client.None() : undefined,
      { execute: [client.enableNonRepudiationChecks, ...(isLoopbackHttp(c.issuer) ? [client.allowInsecureRequests] : [])] })
      .catch((e: unknown) => { discovered = undefined; throw new Error(`OIDC discovery at ${c.issuer} failed: ${(e as Error).message}`); });
    return discovered;
  };
  const exchange = c.tokenExchange;
  // The refresh token comes only with offline access at most issuers.
  const scopes = exchange && !c.scopes.includes('offline_access') ? [...c.scopes, 'offline_access'] : c.scopes;
  return {
    name: c.name, label: c.label, type: 'oidc',
    async start(flowId) {
      const verifier = client.randomPKCECodeVerifier();
      // With OpenPubkey ssh on, the nonce is the hash of the person's new key (opkssh.ts): still unguessable, as the key's `rz` is random.
      const cic = c.opkssh ? createCic() : undefined;
      const nonce = cic?.nonce ?? client.randomNonce();
      const url = client.buildAuthorizationUrl(await config(), {
        redirect_uri: redirectUri, scope: scopes.join(' '), state: flowId, nonce,
        code_challenge: await client.calculatePKCECodeChallenge(verifier), code_challenge_method: 'S256',
      });
      return { url: url.href, secrets: { verifier, nonce, state: flowId, ...(cic ? { opksshKey: cic.privateKey, opksshCic: cic.header } : {}) } };
    },
    flowIdOf: (cb) => cb.url.searchParams.get('state') ?? undefined,
    async finish(cb, secrets) {
      const cfg = await config();
      const tokens = await client.authorizationCodeGrant(cfg, cb.url, {
        pkceCodeVerifier: secrets.verifier!, expectedState: secrets.state!, expectedNonce: secrets.nonce!, idTokenExpected: true,
      }, { redirect_uri: redirectUri }).catch((e: unknown) => { throw new Error(why(e)); });
      const idClaims = tokens.claims()!;
      const info = cfg.serverMetadata().userinfo_endpoint ? await client.fetchUserInfo(cfg, tokens.access_token, idClaims.sub) : {};
      // The ID token is signed and checked; userinfo only fills what it lacks.
      const claims: Record<string, unknown> = { ...info, ...idClaims };
      const who = claimsIdentity(c.name, idClaims.sub, claims, c.claims, c.trustUnverifiedEmail);
      // The ID token was checked above, its nonce the CIC's: with the CIC's signature it is the person's PK token.
      const opkssh = secrets.opksshKey && secrets.opksshCic && tokens.id_token
        ? { privateKey: secrets.opksshKey, pkToken: pkToken(tokens.id_token, { privateKey: secrets.opksshKey, header: secrets.opksshCic }) } : undefined;
      return { who, ...(exchange && tokens.refresh_token ? { refreshToken: tokens.refresh_token } : {}), ...(opkssh ? { opkssh } : {}) };
    },
    ...(exchange ? {
      async exchange(refreshToken: string): Promise<ExchangedToken> {
        const cfg = await config();
        const fresh = await client.refreshTokenGrant(cfg, refreshToken).catch((e: unknown) => { throw new Error(`refresh: ${why(e)}`, { cause: e }); });
        const out = await client.genericGrantRequest(cfg, TOKEN_EXCHANGE_GRANT, {
          subject_token: fresh.access_token, subject_token_type: ACCESS_TOKEN_TYPE, audience: exchange.audience, requested_token_type: exchange.requestedTokenType,
        }).catch((e: unknown) => { throw new Error(`token exchange: ${why(e)}`, { cause: e }); });
        return { token: out.access_token, expiresAt: expiresAt(out.access_token, out.expires_in), ...(fresh.refresh_token ? { refreshToken: fresh.refresh_token } : {}) };
      },
    } : {}),
  };
}

/** When an exchanged token expires: by `expires_in`, else its `exp` when it is a JWT, else EXCHANGED_DEFAULT_S from now. */
function expiresAt(token: string, expiresIn: number | undefined): number {
  if (expiresIn !== undefined) return Date.now() + expiresIn * 1000;
  try {
    const { exp } = decodeJwt(token);
    if (typeof exp === 'number') return exp * 1000;
  } catch { /* not a JWT */ }
  return Date.now() + EXCHANGED_DEFAULT_S * 1000;
}

/** Whether the issuer refused a refresh token (`invalid_grant`): it is spent or revoked, and kept no more. */
export const refreshRefused = (e: unknown): boolean => {
  const cause = e instanceof Error ? e.cause : undefined;
  return cause instanceof client.ResponseBodyError && cause.error === 'invalid_grant' && e instanceof Error && e.message.startsWith('refresh:');
};

/** openid-client's error with the cause it wraps, which names the claim or the key: `unexpected JWT claim value encountered: unexpected JWT "aud" (audience) claim value`. */
function why(e: unknown): string {
  // The issuer's own error code and words, as its token endpoint answered them (RFC 6749 5.2).
  if (e instanceof client.ResponseBodyError) return `${e.message}: ${e.error}${e.error_description ? ` (${e.error_description})` : ''}`;
  const message = e instanceof Error ? e.message : String(e);
  const cause = e instanceof Error && e.cause instanceof Error ? e.cause.message : undefined;
  return cause && cause !== message ? `${message}: ${cause}` : message;
}
