// The hopper's end of path 2 of the acting person on a machine (issue #3149 part 7, design.md "The acting person on a
// machine"): for a person who signed in through an OIDC realm with its token exchange on, the identity provider's own
// token in each of their calls to a client target (`actingPersonIdp`), which a machine that trusts the issuer checks
// (src/client/idp-token.ts). At sign-in the person's refresh token is kept in their user's vault, sealed, as the system
// secret `idp-refresh.<realm>.<person hash>`; for a call made in `actingOnMachine` it is exchanged at the realm's issuer
// (src/auth/oidc.ts `exchange`). The token is held in memory until a minute before it expires, so a terminal that reads
// the screen each second asks the issuer once in that time; two calls at once wait for one exchange. A rotated refresh
// token is kept in place of the old one; one the issuer refuses (`invalid_grant`) is removed, and the person's calls go
// with no token until they sign in again. Nothing here logs or answers a token.
import { createHash } from 'node:crypto';
import type { Clock } from '../domain/ports.ts';
import type { SystemSecretName } from '../domain/vault.ts';
import type { SystemSecrets } from '../vault/system.ts';
import { machineActor } from './acting-person.ts';
import { refreshRefused } from './oidc.ts';
import type { ExchangedToken } from './realm.ts';

/** How long before it expires an exchanged token is no longer sent: a call and the machine's clock need the margin. */
export const EXCHANGED_MARGIN_MS = 60_000;
/** Who keeps the refresh token, in its vault event. */
const BY = 'hopper (sign-in token exchange)';

/** The system secret that holds `person`'s refresh token for realm `realm`: the person by a hash, never by name. */
export const idpRefreshSecret = (realm: string, person: string): SystemSecretName =>
  `idp-refresh.${realm}.${createHash('sha256').update(person, 'utf8').digest('hex').slice(0, 32)}`;

export interface IdpTokens {
  /** Keeps `person`'s refresh token of realm `realm`, at their sign-in: it takes the place of the one before. */
  keep(realm: string, person: string, refreshToken: string): void;
  /** The identity provider's token for the actor of this call (`machineActor`); undefined for a job's own call, or when there is none. */
  token(): Promise<string | undefined>;
}

export function createIdpTokens(o: {
  secrets: Pick<SystemSecrets, 'open' | 'keep' | 'drop'>;
  /** The realm's exchange: undefined when the realm is gone or off, or its token exchange is not on. */
  exchange: (realm: string, refreshToken: string) => Promise<ExchangedToken | undefined>;
  clock: Clock;
  logger: { warn(line: string): void };
}): IdpTokens {
  const held = new Map<SystemSecretName, ExchangedToken>();
  const asking = new Map<SystemSecretName, Promise<string | undefined>>();
  const said = new Map<SystemSecretName, string>();
  const warn = (name: SystemSecretName, realm: string, why: string): undefined => {
    if (said.get(name) !== why) o.logger.warn(`hopper: no identity provider token for a call through realm ${realm}: ${why}`);
    said.set(name, why);
    return undefined;
  };

  async function exchanged(name: SystemSecretName, realm: string): Promise<string | undefined> {
    let refresh: string | undefined;
    try { refresh = o.secrets.open(name, 'identity provider token'); } catch (e) { return warn(name, realm, `its refresh token cannot be opened: ${(e as Error).message}`); }
    if (refresh === undefined) return undefined;
    let out: ExchangedToken | undefined;
    try {
      out = await o.exchange(realm, refresh);
    } catch (e) {
      if (refreshRefused(e)) {
        o.secrets.drop(name, BY);
        return warn(name, realm, 'the identity provider refused the refresh token: it is removed, and a new sign-in keeps a new one');
      }
      return warn(name, realm, (e as Error).message);
    }
    if (!out) return undefined;
    if (out.refreshToken && out.refreshToken !== refresh) {
      const kept = o.secrets.keep(name, out.refreshToken, BY, { rotated: true, noLast4: true });
      if (!kept.ok) warn(name, realm, `the rotated refresh token cannot be kept: ${kept.error}`);
    }
    held.set(name, out);
    said.delete(name);
    return out.token;
  }

  return {
    keep(realm, person, refreshToken) {
      const name = idpRefreshSecret(realm, person);
      held.delete(name);
      const kept = o.secrets.keep(name, refreshToken, BY, { rotated: true, noLast4: true });
      if (!kept.ok) warn(name, realm, `the refresh token cannot be kept: ${kept.error}`);
    },
    async token() {
      const actor = machineActor();
      if (!actor?.realm) return undefined;
      const name = idpRefreshSecret(actor.realm, actor.person);
      const h = held.get(name);
      if (h && h.expiresAt - EXCHANGED_MARGIN_MS > o.clock.now().getTime()) return h.token;
      held.delete(name);
      let p = asking.get(name);
      if (!p) {
        p = exchanged(name, actor.realm).finally(() => asking.delete(name));
        asking.set(name, p);
      }
      return p;
    },
  };
}
