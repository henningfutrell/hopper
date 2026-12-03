// OpenPubkey ssh (`opkssh`) for an OIDC realm (issue #3149 part 9, design.md "The acting person on a machine"). opkssh
// lets a machine's sshd take a person's own ID token: its `AuthorizedKeysCommand` (`opkssh verify %u %k %t`) checks an
// ssh certificate that carries a **PK token** — the ID token, signed by the issuer, whose `nonce` commits to a key, and a
// second signature over the same claims by that key. The hopper makes the key at the sign-in: the nonce it sends the
// issuer is the hash of the **client instance claims** (CIC) that name the key, so the ID token the issuer signs names it.
//
// The format is OpenPubkey's (github.com/openpubkey/openpubkey, pktoken and clientinstance), as opkssh v0.20 reads it:
// - the CIC is the protected header of the key's signature: `{ alg, rz, typ: "CIC", upk }`, `upk` the key's public JWK
//   with its `alg`, `rz` 32 random bytes in hex;
// - the nonce is the CIC's SHA3-256, base64url with no padding, of its JSON with sorted keys and no spaces (Go's
//   json.Marshal of the header as a map, which the verifier hashes again);
// - the PK token, compact: `<payload>:<issuer's header>:<issuer's signature>:<CIC header>:<CIC signature>`, the payload the
//   ID token's own segment, and the CIC signature ES256 over `<CIC header>.<payload>`.
// No library: OpenPubkey has none for Node, and the format is the few lines below; the signature is node:crypto's.
import { createHash, createPrivateKey, generateKeyPairSync, randomBytes, sign } from 'node:crypto';

/** A sign-in's key for its PK token: the private key (PKCS #8 PEM) and the CIC header it is named by (canonical JSON). */
export interface OpksshCic { privateKey: string; header: string }

/** A person's PK token and its key, as the hopper keeps them: an ssh certificate is made of these. */
export interface OpksshToken { privateKey: string; pkToken: string }

const b64url = (b: Buffer | string): string => Buffer.from(b).toString('base64url');

/** JSON as Go's json.Marshal writes a decoded map: keys sorted at every level, no spaces. */
export function canonicalJson(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(canonicalJson).join(',')}]`;
  if (v !== null && typeof v === 'object') {
    const o = v as Record<string, unknown>;
    return `{${Object.keys(o).sort().map((k) => `${JSON.stringify(k)}:${canonicalJson(o[k])}`).join(',')}}`;
  }
  return JSON.stringify(v);
}

/** The nonce a CIC header commits to: its SHA3-256, base64url. */
export const cicNonce = (header: string): string => b64url(createHash('sha3-256').update(canonicalJson(JSON.parse(header)), 'utf8').digest());

/** A fresh P-256 key and its CIC, for one sign-in. */
export function createCic(): OpksshCic & { nonce: string } {
  const { privateKey, publicKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' });
  const jwk = publicKey.export({ format: 'jwk' });
  const header = canonicalJson({ alg: 'ES256', rz: randomBytes(32).toString('hex'), typ: 'CIC', upk: { alg: 'ES256', crv: jwk.crv, kty: jwk.kty, x: jwk.x, y: jwk.y } });
  return { privateKey: privateKey.export({ format: 'pem', type: 'pkcs8' }).toString(), header, nonce: cicNonce(header) };
}

/** The PK token of `idToken`, whose nonce must be the CIC's: the issuer's signature and the CIC's over its claims. */
export function pkToken(idToken: string, cic: OpksshCic): string {
  const parts = idToken.split('.');
  if (parts.length !== 3) throw new Error('the ID token is not a compact JWS');
  const [opHeader, payload, opSignature] = parts as [string, string, string];
  const claims = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8')) as { nonce?: unknown };
  if (claims.nonce !== cicNonce(cic.header)) throw new Error('the ID token\'s nonce does not name the sign-in\'s key');
  const cicHeader = b64url(cic.header);
  const signature = sign('sha256', Buffer.from(`${cicHeader}.${payload}`, 'ascii'), { key: createPrivateKey(cic.privateKey), dsaEncoding: 'ieee-p1363' });
  return [payload, opHeader, opSignature, cicHeader, b64url(signature)].join(':');
}

/** When a PK token's ID token was issued (ms), from its `iat`; undefined when it has none. opkssh's max-age policies read it. */
export function pkTokenIssuedAt(token: string): number | undefined {
  const payload = token.split(':')[0] ?? '';
  try {
    const { iat } = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8')) as { iat?: unknown };
    return typeof iat === 'number' ? iat * 1000 : undefined;
  } catch {
    return undefined;
  }
}
