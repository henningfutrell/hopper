// The acting person on a client target (issue #3149, design.md "The acting person on a machine"). The link proves which
// machine and which hopper talk; it does not say who acts. So the hopper puts an **acting person token** in the body of
// each `/herdr` and `/turn` call: a JWT it signed with its acting person key (EdDSA, Ed25519), for this machine alone
// (`aud` `hopper-client:<machine key>`), for at most a minute. The client checks the token itself, against the keys the
// hopper publishes at `/.well-known/jwks.json`, then against its own allow rules, and logs who acted. The body is in the
// call's HMAC (signature.ts), so nobody on the way can swap the token. What the client does with a call that has no
// valid token is the machine's own setting, never the hopper's (`HOPPER_CLIENT_ACTING_PERSON`): off (the default), log, or
// required. A call a person makes through the hopper — a terminal read or input (part 2) — also names that person as
// the token's actor (`act`, RFC 8693 4.1): `sub` stays the user the machine belongs to; `act` also names the sign-in
// realm the person signed in through and their groups there (part 3). A machine that trusts identity providers of its own
// (part 6, idp-token.ts) also needs, for a call that names an actor, a token one of them signed for that person.
// node:crypto only: the client is installed as plain files, with no node_modules (signature.ts).
// Imports nothing of hopper: it is one of the client's files.
import { createPublicKey, verify, type KeyObject } from 'node:crypto';
import { IDP_TOKEN_FIELD, checkIdpToken, claimedIssuer, createIssuerKeys, idpName, namesActor, type IdpJwk, type TrustedIssuer } from './idp-token.ts';
import type { LocalUserCheck } from './local-user.ts';

/** The body field of a `/herdr` or `/turn` call that holds the acting person token. */
export const ACTING_PERSON_FIELD = 'actingPerson';
/** Where the hopper publishes the public halves of its acting person keys (a JWK set). */
export const JWKS_PATH = '/.well-known/jwks.json';
/** The issuer of every acting person token starts so; the rest is the hopper's instance id. */
export const ISSUER_PREFIX = 'urn:hopper:instance:';
/** How long an acting person token is good for. */
export const ACTING_PERSON_TTL_S = 60;
/** Seconds of clock difference between the hopper and the machine a token's times may carry. */
const CLOCK_TOLERANCE_S = 30;
/** The most characters the actor's groups take in a token, as JSON: the hopper keeps the first groups that fit. */
export const ACTOR_GROUPS_MAX_CHARS = 2048;
/** The longest acting person token the client reads. */
const TOKEN_MAX_CHARS = 8192;
/** The calls that carry an acting person token. */
export const ACTING_PERSON_PATHS: readonly string[] = ['/herdr', '/turn'];

/** The audience of a token for the machine with machine key `machineKey`: no other machine takes it. */
export const actingPersonAudience = (machineKey: string): string => `hopper-client:${machineKey}`;

/** What the machine does with a call and its token: `off` checks nothing, `log` checks and logs, `required` also refuses. */
export type ActingPersonMode = 'off' | 'log' | 'required';
export const ACTING_PERSON_MODES: readonly ActingPersonMode[] = ['off', 'log', 'required'];

/**
 * The machine's acting person setting as its client says it in `/release` (part 4): its mode and how many allow rules it
 * has, never the rules themselves. The hopper shows it on the Machines page; it changes nothing on the hopper.
 */
export interface ActingPersonSetting {
  mode: ActingPersonMode;
  rules: number;
  /** How many identity providers it trusts (part 6); absent from a client older than part 6, or none. */
  issuers?: number;
  /** How many entries map people to local users (part 8); absent from a client older than part 8, or none. */
  localUsers?: number;
}
/** The most allow rules a client's setting may say; a larger count is no setting. */
const MAX_RULES_SAID = 10_000;
const count = (v: unknown): v is number => typeof v === 'number' && Number.isInteger(v) && v >= 0 && v <= MAX_RULES_SAID;
/** A client's `/release` field read as its setting: a known mode and a whole count; anything else (a client older than part 4) is none. */
export function actingPersonSettingOf(v: unknown): ActingPersonSetting | undefined {
  const { mode, rules, issuers, localUsers } = (v ?? {}) as { mode?: unknown; rules?: unknown; issuers?: unknown; localUsers?: unknown };
  if (typeof mode !== 'string' || !(ACTING_PERSON_MODES as readonly string[]).includes(mode)) return undefined;
  if (!count(rules)) return undefined;
  return { mode: mode as ActingPersonMode, rules, ...(count(issuers) && issuers > 0 ? { issuers } : {}), ...(count(localUsers) && localUsers > 0 ? { localUsers } : {}) };
}

/** A JWK's public half, as a JWK set carries it. */
export interface PublicJwk { kty: string; crv?: string; x?: string; kid?: string; alg?: string; use?: string }

/**
 * Who acts, as a valid token says: the hopper's user (`sub`), their name and verified email, the issuer, and — for a call a
 * person made, such as a terminal read or input — that person (`act.sub`: their verified email, else their sign-in name)
 * and the way they acted (`act.via`: ui, api or cli), the sign-in realm they signed in through (`act.realm`) and their
 * groups there (`act.groups`).
 */
export interface ActingPerson { iss: string; sub: string; name?: string; email?: string; jti?: string; act?: { sub: string; via?: string; realm?: string; groups?: string[] } }

export type TokenCheck = { ok: true; person: ActingPerson } | { ok: false; why: string; unknownKey?: boolean };

const B64URL = /^[A-Za-z0-9_-]+$/;
const json = (part: string): Record<string, unknown> | undefined => {
  if (!B64URL.test(part)) return undefined;
  try {
    const v: unknown = JSON.parse(Buffer.from(part, 'base64url').toString('utf8'));
    return typeof v === 'object' && v !== null && !Array.isArray(v) ? v as Record<string, unknown> : undefined;
  } catch { return undefined; }
};

/** The Ed25519 key a JWK names, or undefined for any other kind of key. */
function keyOf(jwk: PublicJwk): KeyObject | undefined {
  if (jwk.kty !== 'OKP' || jwk.crv !== 'Ed25519' || typeof jwk.x !== 'string') return undefined;
  try { return createPublicKey({ key: { kty: 'OKP', crv: 'Ed25519', x: jwk.x }, format: 'jwk' }); } catch { return undefined; }
}

/**
 * Checks an acting person token: its form, its signature by one of `keys` (EdDSA only: the header's `alg` is never
 * trusted to pick another), its issuer, its audience (`audience` exactly), its times, and that it names a subject.
 */
export function checkActingPersonToken(token: unknown, keys: readonly PublicJwk[], audience: string, nowMs: number): TokenCheck {
  if (typeof token !== 'string' || token.length > TOKEN_MAX_CHARS) return { ok: false, why: 'the acting person token is not a JWT' };
  const parts = token.split('.');
  if (parts.length !== 3) return { ok: false, why: 'the acting person token is not a JWT' };
  const [h, p, s] = parts as [string, string, string];
  const header = json(h);
  const claims = json(p);
  if (!header || !claims || !B64URL.test(s)) return { ok: false, why: 'the acting person token is not a JWT' };
  if (header.alg !== 'EdDSA') return { ok: false, why: `the acting person token is signed with ${JSON.stringify(header.alg)}, not EdDSA` };
  const jwk = keys.find((k) => k.kid !== undefined && k.kid === header.kid);
  const key = jwk && keyOf(jwk);
  if (!key) return { ok: false, why: `the acting person token names a key the hopper does not publish (${JSON.stringify(header.kid)})`, unknownKey: true };
  if (!verify(null, Buffer.from(`${h}.${p}`), key, Buffer.from(s, 'base64url'))) return { ok: false, why: 'the acting person token\'s signature is not the hopper\'s' };
  if (typeof claims.iss !== 'string' || !claims.iss.startsWith(ISSUER_PREFIX)) return { ok: false, why: 'the acting person token is not a hopper\'s (iss)' };
  const aud = Array.isArray(claims.aud) ? claims.aud : [claims.aud];
  if (!aud.includes(audience)) return { ok: false, why: 'the acting person token is for another machine (aud)' };
  const now = nowMs / 1000;
  if (typeof claims.exp !== 'number' || claims.exp + CLOCK_TOLERANCE_S < now) return { ok: false, why: 'the acting person token has expired' };
  if (typeof claims.nbf === 'number' && claims.nbf - CLOCK_TOLERANCE_S > now) return { ok: false, why: 'the acting person token is not good yet' };
  if (typeof claims.iat === 'number' && claims.iat - CLOCK_TOLERANCE_S > now) return { ok: false, why: 'the acting person token was issued in the future' };
  if (typeof claims.sub !== 'string' || !claims.sub) return { ok: false, why: 'the acting person token names no subject (sub)' };
  const str = (v: unknown): string | undefined => (typeof v === 'string' && v ? v : undefined);
  const name = str(claims.name), email = str(claims.email), jti = str(claims.jti);
  let act: ActingPerson['act'];
  if (claims.act !== undefined) {
    const a = claims.act as Record<string, unknown> | null;
    const sub = typeof a === 'object' && a !== null ? str(a.sub) : undefined;
    if (!sub) return { ok: false, why: 'the acting person token\'s actor (act) names no subject' };
    const via = str(a!.via), realm = str(a!.realm);
    const groups = a!.groups;
    if (groups !== undefined && !(Array.isArray(groups) && groups.every((g) => typeof g === 'string'))) return { ok: false, why: 'the acting person token\'s actor groups (act.groups) are not a list of names' };
    act = { sub, ...(via ? { via } : {}), ...(realm ? { realm } : {}), ...(groups ? { groups: groups as string[] } : {}) };
  }
  return { ok: true, person: { iss: claims.iss, sub: claims.sub, ...(name ? { name } : {}), ...(email ? { email } : {}), ...(jti ? { jti } : {}), ...(act ? { act } : {}) } };
}

/**
 * One allow rule of the machine. User rules judge the user a call acts for: `email:<address>`, `email:*@<domain>` or
 * `sub:<the hopper's user id>`. Actor rules judge the person who acts, in a call that names one: `actor:<person>`
 * (their verified email or sign-in name), `actor:*@<domain>` or `group:<name>` (one of their groups). Realm rules,
 * `realm:<name>`, judge the sign-in realm the actor signed in through.
 */
export type AllowRule = { kind: 'email' | 'email-domain' | 'sub' | 'actor' | 'actor-domain' | 'group' | 'realm'; value: string };
const ACTOR_KINDS: readonly AllowRule['kind'][] = ['actor', 'actor-domain', 'group'];

/** The allow rules `HOPPER_CLIENT_ACTING_PERSON_ALLOW` names, comma-separated. Throws, saying what a rule must be. */
export function parseAllowRules(text: string | undefined): AllowRule[] {
  return (text ?? '').split(',').map((r) => r.trim()).filter(Boolean).map((r): AllowRule => {
    const at = r.indexOf(':');
    const kind = at < 0 ? '' : r.slice(0, at), value = at < 0 ? '' : r.slice(at + 1).trim();
    if (kind === 'sub' && value) return { kind: 'sub', value };
    if (kind === 'email' && /^\*@[^@\s]+$/.test(value)) return { kind: 'email-domain', value: value.slice(2).toLowerCase() };
    if (kind === 'email' && /^[^@\s*]+@[^@\s]+$/.test(value)) return { kind: 'email', value: value.toLowerCase() };
    if (kind === 'actor' && /^\*@[^@\s]+$/.test(value)) return { kind: 'actor-domain', value: value.slice(2).toLowerCase() };
    if (kind === 'actor' && value && !value.includes('*')) return { kind: 'actor', value: value.toLowerCase() };
    if ((kind === 'group' || kind === 'realm') && value) return { kind, value: value.toLowerCase() };
    throw new Error(`HOPPER_CLIENT_ACTING_PERSON_ALLOW: ${JSON.stringify(r)} is not a rule: write email:<address>, email:*@<domain>, sub:<user id>, actor:<person>, actor:*@<domain>, group:<name> or realm:<name>`);
  });
}

/**
 * Whether the rules allow the call: its user must match a user rule, when there are any; and its actor, when it names
 * one, must match an actor rule, when there are any, and a realm rule, when there are any. No rules allow every person
 * a valid token names.
 */
export function allowed(rules: readonly AllowRule[], p: ActingPerson): boolean {
  const actors = rules.filter((r) => ACTOR_KINDS.includes(r.kind)), realms = rules.filter((r) => r.kind === 'realm');
  const users = rules.filter((r) => !ACTOR_KINDS.includes(r.kind) && r.kind !== 'realm');
  const email = p.email?.toLowerCase();
  const user = !users.length || users.some((r) => (r.kind === 'sub' ? r.value === p.sub : r.kind === 'email' ? r.value === email : email?.endsWith(`@${r.value}`) === true));
  if (!user) return false;
  if (!p.act) return true;
  const who = p.act.sub.toLowerCase(), realm = p.act.realm?.toLowerCase();
  const groups = new Set((p.act.groups ?? []).map((g) => g.toLowerCase()));
  const actor = !actors.length || actors.some((r) => (r.kind === 'actor' ? r.value === who : r.kind === 'group' ? groups.has(r.value) : who.endsWith(`@${r.value}`)));
  return actor && (!realms.length || realms.some((r) => r.value === realm));
}

/** The mode `HOPPER_CLIENT_ACTING_PERSON` names; default off. Throws on any other word. */
export function modeOf(text: string | undefined): ActingPersonMode {
  const v = (text ?? '').trim() || 'off';
  if ((ACTING_PERSON_MODES as readonly string[]).includes(v)) return v as ActingPersonMode;
  throw new Error(`HOPPER_CLIENT_ACTING_PERSON must be one of ${ACTING_PERSON_MODES.join(', ')}: ${JSON.stringify(v)}`);
}

export interface ActingPersonGateOptions {
  mode: Exclude<ActingPersonMode, 'off'>;
  allow: readonly AllowRule[];
  /** This machine's machine key: the audience a token must name. */
  machineKey: string;
  /** Reads the hopper's JWK set (its `/.well-known/jwks.json`); rejects when it cannot. */
  readKeys: () => Promise<PublicJwk[]>;
  /** The identity providers the machine trusts (part 6): a call that names an actor also needs one's token for that person. */
  issuers?: readonly TrustedIssuer[];
  /** Reads an issuer's keys (`readIssuerKeys`); rejects when it cannot. */
  readIssuerKeys?: (issuer: string) => Promise<IdpJwk[]>;
  /** The local user a person acts as (part 8, local-user.ts): a refusal, or the user the log line names. */
  localUser?: (p: ActingPerson) => LocalUserCheck;
  log: (line: string) => void;
  now?: () => number;
}

/** How long the keys read are used before they are read again, and the least time between two reads. */
const KEYS_FOR_MS = 5 * 60_000, KEYS_AGAIN_MS = 60_000;
/** How long one person's calls on one path are logged once: a job's herdr calls come every few seconds. */
const LOG_EVERY_MS = 10 * 60_000;

/**
 * The machine's gate for a call's acting person: undefined lets the call run, a string is its refusal. In `log` mode it
 * never refuses. Each refusal is logged; each person who acts is logged once per path in LOG_EVERY_MS, and every `/turn`.
 */
export function createActingPersonGate(o: ActingPersonGateOptions): (path: string, body: string) => Promise<string | undefined> {
  const now = o.now ?? Date.now;
  const audience = actingPersonAudience(o.machineKey);
  let keys: PublicJwk[] = [];
  let readAt = -Infinity;
  const logged = new Map<string, number>();
  const read = async (): Promise<void> => {
    if (now() - readAt < KEYS_AGAIN_MS) return;
    readAt = now();
    try { keys = await o.readKeys(); } catch (e) { o.log(`hopper-client: the hopper's acting person keys could not be read: ${(e as Error).message}`); }
  };
  const once = (key: string, line: string, always = false): void => {
    const at = logged.get(key);
    if (!always && at !== undefined && now() - at < LOG_EVERY_MS) return;
    for (const [k, t] of logged) if (now() - t >= LOG_EVERY_MS) logged.delete(k);
    logged.set(key, now());
    o.log(line);
  };
  const refuse = (path: string, why: string): string | undefined => {
    once(`refused\n${path}\n${why}`, `hopper-client: ${o.mode === 'required' ? 'refused' : 'would refuse'} ${path}: ${why}`, o.mode === 'required');
    return o.mode === 'required' ? `refused: ${why}` : undefined;
  };
  const issuers = o.issuers ?? [];
  const issuerKeys = createIssuerKeys(o.readIssuerKeys ?? (async () => { throw new Error('no reader of an issuer\'s keys'); }), now, o.log);
  /** The trusted issuer whose token names the actor, or the refusal. */
  const viaIdp = async (actor: string, idpToken: unknown): Promise<{ issuer: string } | { why: string }> => {
    if (idpToken === undefined) return { why: `${actor} acts with no identity provider token: this machine trusts ${issuers.length} issuer${issuers.length === 1 ? '' : 's'} (HOPPER_CLIENT_ACTING_PERSON_ISSUERS)` };
    const claimed = claimedIssuer(idpToken);
    if (claimed !== undefined && issuers.some((i) => i.issuer === claimed)) await issuerKeys.fresh(claimed);
    let c = checkIdpToken(idpToken, issuers, issuerKeys.of, now());
    if (!c.ok && c.unknownKey) { await issuerKeys.again(c.unknownKey); c = checkIdpToken(idpToken, issuers, issuerKeys.of, now()); }
    if (!c.ok) return { why: c.why };
    if (!namesActor(c.idp, actor)) return { why: `the identity provider token names ${idpName(c.idp)}, not the actor ${actor}` };
    return { issuer: c.idp.iss };
  };
  return async (path, body) => {
    if (!ACTING_PERSON_PATHS.includes(path)) return undefined;
    let token: unknown, idpToken: unknown;
    try {
      const fields = JSON.parse(body) as Record<string, unknown> | null;
      token = fields?.[ACTING_PERSON_FIELD];
      idpToken = fields?.[IDP_TOKEN_FIELD];
    } catch { token = undefined; }
    if (token === undefined) return refuse(path, `no acting person token: this machine ${o.mode === 'required' ? 'requires' : 'asks for'} one (HOPPER_CLIENT_ACTING_PERSON=${o.mode})`);
    if (now() - readAt >= KEYS_FOR_MS) await read();
    let c = checkActingPersonToken(token, keys, audience, now());
    if (!c.ok && c.unknownKey) { await read(); c = checkActingPersonToken(token, keys, audience, now()); }
    if (!c.ok) return refuse(path, c.why);
    const p = c.person;
    let idp = '';
    if (p.act && issuers.length) {
      const v = await viaIdp(p.act.sub, idpToken);
      if ('why' in v) return refuse(path, v.why);
      idp = `, identity provider ${v.issuer}`;
    }
    if (!allowed(o.allow, p)) {
      const { act: _act, ...asUser } = p;
      const userOk = allowed(o.allow, asUser);
      return refuse(path, `${userOk && p.act ? p.act.sub : p.email ?? p.sub} is not allowed on this machine (HOPPER_CLIENT_ACTING_PERSON_ALLOW)`);
    }
    const local = o.localUser?.(p) ?? { ok: true as const };
    if (!local.ok) return refuse(path, local.why);
    const as = local.user ? `, local user ${local.user}` : '';
    const user = `${p.sub}${p.email ? ` <${p.email}>` : ''}${p.name ? ` (${p.name})` : ''}`;
    const who = p.act ? `${p.act.sub}${p.act.via ? ` via ${p.act.via}` : ''}${p.act.realm ? `, realm ${p.act.realm}` : ''}${idp}${as}, for ${user}` : `${user}${as}`;
    once(`acted\n${path}\n${p.iss}\n${p.sub}\n${p.act?.sub ?? ''}\n${p.act?.via ?? ''}\n${p.act?.realm ?? ''}\n${idp}\n${as}`, `hopper-client: acting person ${who} on ${path}, issuer ${p.iss}${p.jti ? `, token ${p.jti}` : ''}`, path === '/turn');
    return undefined;
  };
}

/** Reads the hopper's JWK set at `url` (the hopper's URL this machine dials). */
export const readHopperKeys = (url: string) => async (): Promise<PublicJwk[]> => {
  const r = await fetch(new URL(JWKS_PATH, url), { signal: AbortSignal.timeout(15000), headers: { accept: 'application/json' } });
  if (!r.ok) throw new Error(`${new URL(JWKS_PATH, url).href} answered ${r.status}`);
  const v = await r.json() as { keys?: unknown };
  if (!Array.isArray(v.keys)) throw new Error('the hopper\'s answer has no keys');
  return v.keys.filter((k): k is PublicJwk => typeof k === 'object' && k !== null && typeof (k as PublicJwk).kty === 'string');
};
