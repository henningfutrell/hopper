// The hopper's side of the acting person on a machine (issue #3149, design.md "The acting person on a machine"): the
// **acting person key**, an Ed25519 key the hopper makes once and keeps as a system secret of the instance's vault
// (`system/acting-person.key`, sealed), and the **acting person token** it signs with it for each `/herdr` and `/turn`
// call to a client target — a JWT (jose), `iss` the hopper's instance, `aud` that one machine, `sub` the user the call
// acts for, their name and verified email, for ACTING_PERSON_TTL_S. The public half is published at
// `/.well-known/jwks.json` (src/http/acting-person-keys.ts); the client checks a token itself
// (src/client/acting-person.ts). Without the master key no key is kept, so no token is signed: a machine that requires
// one then refuses the call, and says why. A call a person makes through the hopper on the machine — a terminal read or
// input (issue #3149 part 2) — runs inside `actingOnMachine`: the token signed in it names that person as its actor
// (`act`, RFC 8693 4.1), so the machine knows the user it acts for and the person who acts — and, part 3, the sign-in
// realm they signed in through and their groups there, the first that fit in ACTOR_GROUPS_MAX_CHARS.
import { AsyncLocalStorage } from 'node:async_hooks';
import { createPrivateKey, createPublicKey, generateKeyPairSync, randomUUID, type KeyObject } from 'node:crypto';
import { calculateJwkThumbprint, SignJWT } from 'jose';
import { ACTING_PERSON_TTL_S, ACTOR_GROUPS_MAX_CHARS, ISSUER_PREFIX, actingPersonAudience, type PublicJwk } from '../client/acting-person.ts';
import type { Clock } from '../domain/ports.ts';
import type { ActingPerson } from '../domain/types.ts';
import type { SystemSecretName } from '../domain/vault.ts';
import type { SystemSecrets } from '../vault/system.ts';

/** The system secret of the instance's vault that holds the acting person key: its private JWK. */
export const ACTING_PERSON_KEY = 'acting-person.key' satisfies SystemSecretName;
/** Who keeps the key, in its vault event. */
const BY = 'hopper (acting person key)';

/** The person a call acts for: the hopper's user, their name, and their verified email when they have one. */
export interface ActingPersonOf { user: string; name: string; email?: string }

/** The person who acts on a machine, the way they act, and the sign-in realm and groups they signed in with. */
export interface MachineActor extends ActingPerson { realm?: string; groups?: readonly string[] }

const actors = new AsyncLocalStorage<MachineActor>();

/** Runs `fn` as `actor`'s call: each acting person token signed in it names them as its actor. */
export const actingOnMachine = <T>(actor: MachineActor, fn: () => Promise<T>): Promise<T> => actors.run(actor, fn);
/** The person whose call this is, when one is (`actingOnMachine`); undefined for a job's own call. */
export const machineActor = (): MachineActor | undefined => actors.getStore();

/** The first of `groups`, in their order, whose JSON fits in ACTOR_GROUPS_MAX_CHARS. */
export function groupsThatFit(groups: readonly string[]): string[] {
  const kept: string[] = [];
  let chars = 2; // []
  for (const g of groups) {
    const add = JSON.stringify(g).length + (kept.length ? 1 : 0);
    if (chars + add > ACTOR_GROUPS_MAX_CHARS) break;
    kept.push(g);
    chars += add;
  }
  return kept;
}

/** The actor claim (`act`) for `actor`. */
const actClaim = (actor: MachineActor): Record<string, unknown> => ({
  sub: actor.person, via: actor.via, ...(actor.realm ? { realm: actor.realm } : {}), ...(actor.groups ? { groups: groupsThatFit(actor.groups) } : {}),
});

export interface ActingPersonSigner {
  /**
   * A token for `person` on the client target with machine key `machineKey`, with the actor of the call it is signed in
   * (`machineActor`); undefined when no key can be kept or opened.
   */
  token(machineKey: string, person: ActingPersonOf): Promise<string | undefined>;
  /** The JWK set of the public halves: no key before the first token. */
  jwks(): Promise<{ keys: PublicJwk[] }>;
}

interface Key { privateKey: KeyObject; jwk: PublicJwk }

/** The key's public half as a JWK set names it, its id the JWK thumbprint (RFC 7638). */
async function publicJwk(privateKey: KeyObject): Promise<PublicJwk> {
  const { kty, crv, x } = createPublicKey(privateKey).export({ format: 'jwk' });
  const base = { kty: String(kty), crv: String(crv), x: String(x) };
  return { ...base, kid: await calculateJwkThumbprint(base), alg: 'EdDSA', use: 'sig' };
}

export function createActingPersonSigner(o: {
  secrets: Pick<SystemSecrets, 'open' | 'keep'>;
  instanceId: () => string;
  clock: Clock;
  logger: { warn(line: string): void };
}): ActingPersonSigner {
  let held: Key | undefined;
  let said = '';
  const warn = (why: string): undefined => {
    if (why !== said) o.logger.warn(`hopper: no acting person token is signed: ${why}`);
    said = why;
    return undefined;
  };
  /** The key kept; with `mint`, one made and kept when none is. Undefined when it cannot be kept or opened. */
  async function key(mint: boolean): Promise<Key | undefined> {
    if (held) return held;
    let stored: string | undefined;
    try { stored = o.secrets.open(ACTING_PERSON_KEY, 'acting person token'); } catch (e) { return warn(`${ACTING_PERSON_KEY} cannot be opened: ${(e as Error).message}`); }
    if (stored === undefined) {
      if (!mint) return undefined;
      const { privateKey } = generateKeyPairSync('ed25519');
      // The private JWK, kept whole; its last characters are key material, so no last 4 are shown.
      const kept = o.secrets.keep(ACTING_PERSON_KEY, JSON.stringify(privateKey.export({ format: 'jwk' })), BY, { rotated: true, noLast4: true });
      if (!kept.ok) return warn(`${ACTING_PERSON_KEY} cannot be kept: ${kept.error}`);
      stored = o.secrets.open(ACTING_PERSON_KEY, 'acting person token');
      if (stored === undefined) return warn(`${ACTING_PERSON_KEY} was kept but cannot be read back`);
    }
    let privateKey: KeyObject;
    try { privateKey = createPrivateKey({ key: JSON.parse(stored) as Record<string, string>, format: 'jwk' }); } catch (e) { return warn(`${ACTING_PERSON_KEY} is not an Ed25519 key: ${(e as Error).message}`); }
    held = { privateKey, jwk: await publicJwk(privateKey) };
    said = '';
    return held;
  }
  // One load at a time: two first calls must not each make a key.
  let queue: Promise<unknown> = Promise.resolve();
  const loaded = (mint: boolean): Promise<Key | undefined> => {
    const next = queue.then(() => key(mint));
    queue = next.catch(() => undefined);
    return next;
  };
  return {
    async token(machineKey, person) {
      const actor = machineActor();
      const k = await loaded(true);
      if (!k) return undefined;
      const now = Math.floor(o.clock.now().getTime() / 1000);
      return new SignJWT({ name: person.name, ...(person.email ? { email: person.email } : {}), ...(actor ? { act: actClaim(actor) } : {}) })
        .setProtectedHeader({ alg: 'EdDSA', kid: k.jwk.kid!, typ: 'JWT' })
        .setIssuer(`${ISSUER_PREFIX}${o.instanceId()}`).setAudience(actingPersonAudience(machineKey)).setSubject(person.user)
        .setIssuedAt(now).setNotBefore(now).setExpirationTime(now + ACTING_PERSON_TTL_S).setJti(randomUUID())
        .sign(k.privateKey);
    },
    async jwks() {
      const k = await loaded(false);
      return { keys: k ? [k.jwk] : [] };
    },
  };
}
