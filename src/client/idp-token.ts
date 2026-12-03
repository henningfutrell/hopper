// The identity provider's token on a client target (issue #3149 part 6, design.md "The acting person on a machine"): the
// hopper's acting person token says who acts, signed by the hopper. A machine that must not take the hopper's word for
// the person trusts identity providers of its own (`HOPPER_CLIENT_ACTING_PERSON_ISSUERS`: an issuer URL and the audience
// a token must name, for each). Then a call that names an actor (a terminal read or input) must also carry, in its body
// field IDP_TOKEN_FIELD, a token one of those issuers signed for its audience, and that token must name the same person.
// The client reads each issuer's keys from the `jwks_uri` of its OpenID discovery document, on https (http on loopback
// only). The token is in the body, in the call's HMAC (signature.ts), as the hopper's own token is. Getting that token
// for the person (RFC 8693 token exchange at the issuer) is the hopper's; this file only checks it.
// node:crypto only: the client is installed as plain files, with no node_modules. Imports nothing of hopper.
import { constants, createPublicKey, verify, type KeyObject } from 'node:crypto';

/** The body field of a `/herdr` or `/turn` call that holds the identity provider's token for its actor. */
export const IDP_TOKEN_FIELD = 'actingPersonIdp';
/** The machine's setting that names the issuers it trusts. */
const SETTING = 'HOPPER_CLIENT_ACTING_PERSON_ISSUERS';
/** The longest identity provider token the client reads: a provider's access token can carry many claims. */
const TOKEN_MAX_CHARS = 16384;
/** Seconds of clock difference between the provider and the machine a token's times may carry. */
const CLOCK_TOLERANCE_S = 30;

/** An identity provider the machine trusts: its issuer (the token's `iss`, exactly) and the audience a token must name. */
export interface TrustedIssuer { issuer: string; audience: string }

const loopbackHttp = (u: URL): boolean => u.protocol === 'http:' && ['127.0.0.1', 'localhost', '[::1]'].includes(u.hostname);

/** The issuers `HOPPER_CLIENT_ACTING_PERSON_ISSUERS` names: comma-separated `<issuer URL> <audience>`. Throws, saying what one must be. */
export function parseTrustedIssuers(text: string | undefined): TrustedIssuer[] {
  return (text ?? '').split(',').map((e) => e.trim()).filter(Boolean).map((e): TrustedIssuer => {
    const [issuer, audience, ...more] = e.split(/\s+/);
    let url: URL | undefined;
    try { url = new URL(issuer!); } catch { url = undefined; }
    if (!url || !audience || more.length) throw new Error(`${SETTING}: ${JSON.stringify(e)} is not an issuer: write <issuer URL> <audience>`);
    if (url.protocol !== 'https:' && !loopbackHttp(url)) throw new Error(`${SETTING}: ${issuer} must be an https URL (http only on loopback)`);
    return { issuer: issuer!, audience };
  });
}

/** A JWK's public half, as an issuer's JWK set carries it. */
export interface IdpJwk { kty: string; kid?: string; alg?: string; use?: string; n?: string; e?: string; crv?: string; x?: string; y?: string }

/** The algorithms the client takes, each with its kind of key and how node:crypto checks it. Never `none`, never HMAC. */
const ALGS: Record<string, { kty: string; crv?: readonly string[]; hash: string | null; pss?: true; ec?: true }> = {
  RS256: { kty: 'RSA', hash: 'sha256' }, RS384: { kty: 'RSA', hash: 'sha384' }, RS512: { kty: 'RSA', hash: 'sha512' },
  PS256: { kty: 'RSA', hash: 'sha256', pss: true }, PS384: { kty: 'RSA', hash: 'sha384', pss: true }, PS512: { kty: 'RSA', hash: 'sha512', pss: true },
  ES256: { kty: 'EC', crv: ['P-256'], hash: 'sha256', ec: true }, ES384: { kty: 'EC', crv: ['P-384'], hash: 'sha384', ec: true },
  ES512: { kty: 'EC', crv: ['P-521'], hash: 'sha512', ec: true }, EdDSA: { kty: 'OKP', crv: ['Ed25519'], hash: null },
};

/** Who the provider's token names: its issuer, subject, verified email and user name (`preferred_username`). */
export interface IdpPerson { iss: string; sub: string; email?: string; username?: string }

export type IdpCheck = { ok: true; idp: IdpPerson } | { ok: false; why: string; unknownKey?: string };

const B64URL = /^[A-Za-z0-9_-]+$/;
const json = (part: string): Record<string, unknown> | undefined => {
  if (!B64URL.test(part)) return undefined;
  try {
    const v: unknown = JSON.parse(Buffer.from(part, 'base64url').toString('utf8'));
    return typeof v === 'object' && v !== null && !Array.isArray(v) ? v as Record<string, unknown> : undefined;
  } catch { return undefined; }
};

function keyOf(jwk: IdpJwk): KeyObject | undefined {
  try { return createPublicKey({ key: jwk as never, format: 'jwk' }); } catch { return undefined; }
}

/**
 * Checks an identity provider's token: its form; its issuer one of `issuers`; its algorithm one of ALGS, never chosen
 * against the key's kind; its signature by the key `keysOf` gives for that issuer under the header's `kid` (the one key,
 * when the issuer has one and the header names none); its audience, times and subject. `unknownKey` names the issuer
 * whose keys to read again.
 */
export function checkIdpToken(token: unknown, issuers: readonly TrustedIssuer[], keysOf: (issuer: string) => readonly IdpJwk[], nowMs: number): IdpCheck {
  const bad = { ok: false as const, why: 'the identity provider token is not a JWT' };
  if (typeof token !== 'string' || token.length > TOKEN_MAX_CHARS) return bad;
  const parts = token.split('.');
  if (parts.length !== 3) return bad;
  const [h, p, s] = parts as [string, string, string];
  const header = json(h), claims = json(p);
  if (!header || !claims || !B64URL.test(s)) return bad;
  const trusted = issuers.find((i) => i.issuer === claims.iss);
  if (!trusted) return { ok: false, why: `the identity provider token is issued by ${JSON.stringify(claims.iss)}, which this machine does not trust (${SETTING})` };
  const alg = typeof header.alg === 'string' ? ALGS[header.alg] : undefined;
  if (!alg || !Object.hasOwn(ALGS, header.alg as string)) return { ok: false, why: `the identity provider token is signed with ${JSON.stringify(header.alg)}, which this machine does not take` };
  const keys = keysOf(trusted.issuer);
  const jwk = header.kid === undefined ? (keys.length === 1 ? keys[0] : undefined) : keys.find((k) => k.kid === header.kid);
  if (!jwk) return { ok: false, why: `the identity provider token names a key ${trusted.issuer} does not publish (${JSON.stringify(header.kid)})`, unknownKey: trusted.issuer };
  const fits = jwk.kty === alg.kty && (!alg.crv || alg.crv.includes(jwk.crv ?? '')) && (jwk.alg === undefined || jwk.alg === header.alg) && (jwk.use === undefined || jwk.use === 'sig');
  const key = fits ? keyOf(jwk) : undefined;
  if (!key) return { ok: false, why: `the identity provider token's key ${JSON.stringify(header.kid)} is no ${String(header.alg)} key` };
  const sig = Buffer.from(s, 'base64url');
  const opts = alg.pss ? { key, padding: constants.RSA_PKCS1_PSS_PADDING, saltLength: constants.RSA_PSS_SALTLEN_DIGEST } : alg.ec ? { key, dsaEncoding: 'ieee-p1363' as const } : key;
  let good: boolean;
  try { good = verify(alg.hash, Buffer.from(`${h}.${p}`), opts, sig); } catch { good = false; }
  if (!good) return { ok: false, why: `the identity provider token's signature is not ${trusted.issuer}'s` };
  const aud = Array.isArray(claims.aud) ? claims.aud : [claims.aud];
  if (!aud.includes(trusted.audience)) return { ok: false, why: `the identity provider token is for another audience than ${trusted.audience} (aud)` };
  const now = nowMs / 1000;
  if (typeof claims.exp !== 'number' || claims.exp + CLOCK_TOLERANCE_S < now) return { ok: false, why: 'the identity provider token has expired' };
  if (typeof claims.nbf === 'number' && claims.nbf - CLOCK_TOLERANCE_S > now) return { ok: false, why: 'the identity provider token is not good yet' };
  if (typeof claims.iat === 'number' && claims.iat - CLOCK_TOLERANCE_S > now) return { ok: false, why: 'the identity provider token was issued in the future' };
  if (typeof claims.sub !== 'string' || !claims.sub) return { ok: false, why: 'the identity provider token names no subject (sub)' };
  const str = (v: unknown): string | undefined => (typeof v === 'string' && v ? v : undefined);
  // An email the provider says it did not verify is no email.
  const email = claims.email_verified === false ? undefined : str(claims.email), username = str(claims.preferred_username);
  return { ok: true, idp: { iss: trusted.issuer, sub: claims.sub, ...(email ? { email } : {}), ...(username ? { username } : {}) } };
}

/** Whether the provider's token names `actor` (the hopper's `act.sub`): by its email, its user name or its subject, without case. */
export function namesActor(p: IdpPerson, actor: string): boolean {
  const a = actor.toLowerCase();
  return [p.email, p.username, p.sub].some((v) => v !== undefined && v.toLowerCase() === a);
}

/** Who the provider's token names, for a refusal: its email, else its user name, else its subject. */
export const idpName = (p: IdpPerson): string => p.email ?? p.username ?? p.sub;

const fetchJson = async (url: string): Promise<Record<string, unknown>> => {
  const r = await fetch(url, { signal: AbortSignal.timeout(15000), headers: { accept: 'application/json' } });
  if (!r.ok) throw new Error(`${url} answered ${r.status}`);
  return await r.json() as Record<string, unknown>;
};

/** Reads `issuer`'s keys: its discovery document (which must name the same issuer), then its `jwks_uri` (https, or http on loopback). */
export async function readIssuerKeys(issuer: string): Promise<IdpJwk[]> {
  const doc = await fetchJson(`${issuer.replace(/\/$/, '')}/.well-known/openid-configuration`);
  if (doc.issuer !== issuer) throw new Error(`the discovery document of ${issuer} names another issuer (${JSON.stringify(doc.issuer)})`);
  let jwks: URL;
  try { jwks = new URL(String(doc.jwks_uri)); } catch { throw new Error(`the discovery document of ${issuer} names no jwks_uri`); }
  if (jwks.protocol !== 'https:' && !loopbackHttp(jwks)) throw new Error(`the jwks_uri of ${issuer} is not https`);
  const set = await fetchJson(jwks.href);
  if (!Array.isArray(set.keys)) throw new Error(`the keys of ${issuer} are no JWK set`);
  return set.keys.filter((k): k is IdpJwk => typeof k === 'object' && k !== null && typeof (k as IdpJwk).kty === 'string' && Object.values(ALGS).some((a) => a.kty === (k as IdpJwk).kty));
}

/** How long an issuer's keys are used before they are read again, and the least time between two reads of one issuer. */
const KEYS_FOR_MS = 5 * 60_000, KEYS_AGAIN_MS = 60_000;

/** Each trusted issuer's keys, read on first use, again after KEYS_FOR_MS, and for a key not known at most once in KEYS_AGAIN_MS. */
export function createIssuerKeys(read: (issuer: string) => Promise<IdpJwk[]>, now: () => number, log: (line: string) => void): {
  fresh(issuer: string): Promise<void>; again(issuer: string): Promise<void>; of(issuer: string): readonly IdpJwk[];
} {
  const held = new Map<string, { keys: IdpJwk[]; readAt: number; reading?: Promise<void> }>();
  const load = async (issuer: string, after: number): Promise<void> => {
    const h = held.get(issuer);
    // A read under way is waited for: two first calls at once both get the keys.
    if (h && now() - h.readAt < after) return h.reading;
    const reading = read(issuer).then((keys) => { held.set(issuer, { keys, readAt: now() }); }, (e: unknown) => {
      held.set(issuer, { keys: h?.keys ?? [], readAt: now() });
      log(`hopper-client: the keys of ${issuer} could not be read: ${(e as Error).message}`);
    });
    held.set(issuer, { keys: h?.keys ?? [], readAt: now(), reading });
    return reading;
  };
  return {
    fresh: (issuer) => load(issuer, KEYS_FOR_MS),
    again: (issuer) => load(issuer, KEYS_AGAIN_MS),
    of: (issuer) => held.get(issuer)?.keys ?? [],
  };
}

/** The issuer a token says, unchecked: which issuer's keys to have at hand before it is checked. */
export function claimedIssuer(token: unknown): string | undefined {
  if (typeof token !== 'string' || token.length > TOKEN_MAX_CHARS) return undefined;
  const iss = json(token.split('.')[1] ?? '')?.iss;
  return typeof iss === 'string' ? iss : undefined;
}
