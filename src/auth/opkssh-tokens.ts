// A user's PK tokens for OpenPubkey ssh (issue #3149 part 9, design.md "The acting person on a machine"): for each person
// who signed in through an OIDC realm with `opkssh` on, the PK token of that sign-in and its key, kept in the user's
// vault, sealed, as the system secret `opkssh.<realm>.<person hash>` — the person by a hash, never by name. A new sign-in
// replaces it. It is opened once and held in memory after, as each ssh connection of the person asks for it. Nothing
// here logs or answers a token or a key.
import { createHash } from 'node:crypto';
import type { SystemSecretName } from '../domain/vault.ts';
import type { SystemSecrets } from '../vault/system.ts';
import type { OpksshToken } from './opkssh.ts';

/** Who keeps the PK token, in its vault event. */
const BY = 'hopper (sign-in OpenPubkey ssh)';

/** The system secret that holds `person`'s PK token for realm `realm`. */
export const opksshSecret = (realm: string, person: string): SystemSecretName =>
  `opkssh.${realm}.${createHash('sha256').update(person, 'utf8').digest('hex').slice(0, 32)}`;

export interface OpksshTokens {
  /** Keeps `person`'s PK token of realm `realm` and its key, at their sign-in: it takes the place of the one before. */
  keep(realm: string, person: string, token: OpksshToken): void;
  /** `person`'s PK token of realm `realm`, or undefined when there is none or it cannot be opened (said once). */
  token(realm: string, person: string): OpksshToken | undefined;
}

export function createOpksshTokens(o: { secrets: Pick<SystemSecrets, 'open' | 'keep'>; logger: { warn(line: string): void } }): OpksshTokens {
  const held = new Map<SystemSecretName, OpksshToken | null>(); // null: none kept
  const said = new Map<SystemSecretName, string>();
  const warn = (name: SystemSecretName, realm: string, why: string): undefined => {
    if (said.get(name) !== why) o.logger.warn(`hopper: no OpenPubkey ssh certificate for a call through realm ${realm}: ${why}`);
    said.set(name, why);
    return undefined;
  };
  return {
    keep(realm, person, token) {
      const name = opksshSecret(realm, person);
      held.delete(name);
      // The key is key material and the token a credential: no last 4.
      const kept = o.secrets.keep(name, JSON.stringify(token), BY, { rotated: true, noLast4: true });
      if (!kept.ok) warn(name, realm, `the PK token cannot be kept: ${kept.error}`);
      else said.delete(name);
    },
    token(realm, person) {
      const name = opksshSecret(realm, person);
      const h = held.get(name);
      if (h !== undefined) return h ?? undefined;
      let stored: string | undefined;
      try { stored = o.secrets.open(name, 'OpenPubkey ssh certificate'); } catch (e) { return warn(name, realm, `its PK token cannot be opened: ${(e as Error).message}`); }
      if (stored === undefined) { held.set(name, null); return undefined; }
      let v: { privateKey?: unknown; pkToken?: unknown };
      try { v = JSON.parse(stored) as typeof v; } catch { return warn(name, realm, 'its PK token is not one'); }
      if (typeof v.privateKey !== 'string' || typeof v.pkToken !== 'string') return warn(name, realm, 'its PK token is not one');
      const token = { privateKey: v.privateKey, pkToken: v.pkToken };
      held.set(name, token);
      return token;
    },
  };
}
