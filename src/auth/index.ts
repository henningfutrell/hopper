// Signing in through the realms (design.md "Sign-in: realms"). The sign-in config as it applies now, swapped at
// once by `apply` when Settings → Sign-in changes it.
//
// Form realms: the username and password form is tried against the local accounts (issue #1380, `local-accounts.ts`)
// while there is one, then each LDAP realm that is on, in order; the first that accepts the password decides. A local
// account is the hopper's own: an email, a scrypt hash, and the role it signs in with.
//
// Device realms (github; issue #214): the person signs in with a device code entered at GitHub, through
// the hopper's GitHub App (its public client id, no secret). The browser keeps a random
// binding, starts the flow (/ui/auth/<name>/device) and shows the code; the hopper waits for the
// provider in the background; the browser polls (/ui/auth/device/poll) with its binding until the
// sign-in is approved — then its poll is the session, and the token the provider granted becomes the
// connected account of the session's user. Only the browser that began it has the binding. When the
// runtime gives the app's client secret (issue #258), a GitHub realm is also a redirect realm on the
// sign-in origin: GitHub's web flow, the three steps below, the token again the user's connected account.
// The device code stays the fallback: a LAN name or a phone has no callback GitHub knows.
//
// Redirect realms (oidc, saml): three steps, no cookies (they ignore ports; see "UI session and
// mutations"):
//   1. begin: the browser keeps a random binding in localStorage and asks for /ui/auth/<name>/start;
//      a flow (the realm's secrets, the binding's hash) is kept here and the browser goes to the
//      identity provider.
//   2. callback: the identity provider sends the browser back; its answer becomes an Identity and a
//      role, held under a one-time ticket.
//   3. complete: the callback page posts the ticket with the binding from localStorage. Only the
//      browser that began the flow has it, so a callback link handed to someone else signs nobody in.
//
// Gateway realms (issue #215): an auth gateway in front of the hopper signed the person in and forwards
// their token; each gateway realm that is on checks it, in order, and the first that accepts it decides.
// With a role provider (issue #2986, `role-check.ts`, `role-of.ts`) an authorization service decides its roles.
//
// The API door (issue #255): a token in `Authorization: Bearer …` on a read of /api/ is checked here too,
// by the same checks as the UI door: a JWT by the gateway realms (`checkGateway`), any other token by
// GitHub, as a GitHub sign-in asks who its token belongs to. The same role rules grant the role. It signs
// nobody in: the HTTP edge reads as the user the identity is already linked to (src/http/tenants.ts).
// Flows and tickets live in memory: a restart mid-sign-in means signing in again.
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import type { Clock } from '../domain/ports.ts';
import type { Identity, SignInRealmView, UiRole } from '../domain/types.ts';
import type { Connection } from '../domain/ports.ts';
import { deviceFlow, deviceFlowFailure, type Grant, type PendingGrant } from '../connected-accounts/device-flow.ts';
import { whoIs } from '../connected-accounts/identity.ts';
import { CLIENT_ID_VARIABLE, hopperApps, type HopperApps } from '../connected-accounts/hopper-app.ts';
import { webFlow, type WebFlow } from '../connected-accounts/web-flow.ts';
import { isDeviceRealm, isFormRealm, isGatewayRealm, isRedirectRealm, type AuthConfig, type DeviceRealmConfig, type GatewayRealmConfig, type RealmConfig } from './config.ts';
import { createTokenCheck, githubIdentity, type TokenCheckOutcome } from './api-door.ts';
import { createGatewayRealm } from './gateway.ts';
import { createLdapRealm } from './ldap.ts';
import { createLocalAccountsRealm, type LocalAccounts } from './local-accounts.ts';
import { createOidcRealm } from './oidc.ts';
import type { ExchangedToken, FlowSecrets, FormRealm, GatewayRealm, RealmCallback, RedirectRealm } from './realm.ts'; import type { OpksshToken } from './opkssh.ts';
import { roleIn } from './role-of.ts';
import { decideGateway } from './gateway-decide.ts';
import { roleCheckOf, type RoleCheck } from './role-check.ts';
import { createSamlRealm } from './saml.ts';

export { SIGN_IN, loadSignInConfig, signInConfigProblem, type AuthConfig } from './config.ts';
export { AuthEditError, editSignIn, realmsView, type SignInEdit } from './edit.ts';
export type { TokenCheckOutcome } from './api-door.ts';
export { claimGithubAdmin } from './github-admin.ts';
export { claimGatewayAdmin } from './gateway-admin.ts';
export { prepareSignIn } from './start.ts';
export { isSuperAdmin } from './roles.ts';
export { roleIn, roleSourceIn, type RoleSource } from './role-of.ts';

const FLOW_MS = 10 * 60_000;
const TICKET_MS = 2 * 60_000;
/**
 * Starting a flow needs no session, so the pending ones are capped. Past the cap the oldest is
 * evicted: a flood of starts costs a real user at most a retry, never a lockout (rate-limit
 * /ui/auth/ at the reverse proxy: docs/sign-in.md).
 */
const MAX_FLOWS = 10_000;
const BINDING = /^[A-Za-z0-9_-]{32,128}$/;

export const LOCAL_IDENTITY: Identity = { realm: 'local', subject: 'local', name: 'login code', groups: [] };
/** Who a no-sign-in session belongs to: nobody in particular. */
export const NO_SIGN_IN_IDENTITY: Identity = { realm: 'none', subject: 'anonymous', name: 'no sign-in', groups: [] };

export type CallbackOutcome =
  | { ok: true; ticket: string; who: Identity; role: UiRole }
  | { ok: false; status: 400 | 403 | 502; error: string; who?: Identity };

export type GatewayCheckOutcome =
  | { ok: true; who: Identity; role: UiRole }
  | { ok: false; status: 403 | 502; error: string; who?: Identity };

/** A device sign-in begun: the code to show and where it is entered; `flow` names it in the polls. */
export interface DeviceStart { flow: string; userCode: string; verificationUri: string; expiresAt: string }

/** A poll of a device sign-in by the browser that began it; undefined for anyone else, or a flow that is gone. */
export type DevicePoll =
  | { state: 'waiting' }
  | { state: 'approved'; who: Identity; role: UiRole; connection: Connection }
  | { state: 'failed'; status: 403 | 502; error: string; who?: Identity };

export type PasswordOutcome =
  | { ok: true; who: Identity; role: UiRole }
  | { ok: false; status: 403 | 502; error: string; who?: Identity };

export interface SignIn {
  /** The one-time login code works. */
  readonly local: boolean;
  /** No sign-in: the role everyone gets; null when off. */
  readonly none: UiRole | null;
  /** Password sign-in is on: there is a local account, or an LDAP realm is on. */
  readonly password: boolean;
  /** The username and password tried against the form realms that are on, in order. */
  checkPassword(username: string, password: string): Promise<PasswordOutcome>;
  /** A gateway realm is on. */
  readonly gateway: boolean;
  /** The token an auth gateway forwarded on this request, checked by the gateway realms that are on, in order. */
  checkGateway(headers: Record<string, string | string[] | undefined>): Promise<GatewayCheckOutcome>;
  /**
   * The token in `Authorization: Bearer …` (the API door, issue #255): a JWT checked by the gateway realms
   * that are on (`checkGateway`), any other token by GitHub for the first GitHub realm that is on. 401: no
   * token, or none of them accepts it; 403: accepted, but no role; 502: the issuer or GitHub did not answer.
   */
  checkToken(headers: Record<string, string | string[] | undefined>): Promise<TokenCheckOutcome>;
  /** Where an OIDC, GitHub or SAML sign-in starts and ends (known once the daemon listens). */
  origin(): string;
  /** The OIDC and SAML realms that are on, in order. */
  realms(): SignInRealmView[];
  /** The GitHub realms that are on, in order; `redirect` when the app's client secret lets the browser go to GitHub and back. */
  devices(): SignInRealmView[];
  /** Start a device sign-in with this realm for the browser holding `binding`. Throws SignInRefused. */
  beginDevice(name: string, binding: string): Promise<DeviceStart>;
  /** Where the device sign-in is, for the browser that began it; an ended one (approved or failed) is answered once. */
  pollDevice(flow: string, binding: string): DevicePoll | undefined;
  redirectRealm(name: string): RedirectRealm | undefined;
  /** The identity provider URL to send the browser to. Throws SignInRefused. */
  begin(name: string, binding: string): Promise<string>;
  callback(name: string, cb: RealmCallback): Promise<CallbackOutcome>;
  /** The identity and role behind a ticket, once, for the browser holding the binding; a GitHub sign-in's connection, an OIDC realm's refresh token for its token exchange (issue #3149 part 7). */
  complete(ticket: string, binding: string): { who: Identity; role: UiRole; connection?: Connection; refreshToken?: string; opkssh?: OpksshToken } | undefined;
  /** Realm `realm`'s token exchange with a person's refresh token (issue #3149 part 7); undefined: the realm is gone, off or has none. Throws the issuer's refusal. */
  exchange(realm: string, refreshToken: string): Promise<ExchangedToken | undefined>;
  /**
   * The role the sign-in config grants this identity now; null: none, or its realm is gone or off. undefined: a
   * gateway realm's role provider decides it and has not been asked for it since the hopper started (issue #2986):
   * what holds a role keeps it until the next check.
   */
  roleOf(who: Identity): UiRole | null | undefined;
  /** The last answer of the role provider of `who`'s realm (issue #2986); undefined: none since the hopper started, or no provider. */
  providedRole(who: Identity): UiRole | null | undefined;
  /** The sign-in config as it applies now. */
  config(): AuthConfig;
  /** Apply a changed sign-in config at once: the realms, local sign-in and no sign-in. Flows in progress stay. */
  apply(config: AuthConfig): void;
}

export class SignInRefused extends Error {
  readonly status: 400 | 404;
  constructor(status: 400 | 404, message: string) { super(message); this.status = status; }
}

interface Flow { realm: string; binding: string; secrets: FlowSecrets; expires: number }
interface Ticket { who: Identity; role: UiRole; binding: string; expires: number; connection?: Connection; refreshToken?: string; opkssh?: OpksshToken }

const hash = (s: string): Buffer => createHash('sha256').update(s, 'utf8').digest();
const random = (): string => randomBytes(32).toString('hex');

function buildRedirect(r: Extract<RealmConfig, { type: 'oidc' | 'saml' }>, origin: string): RedirectRealm {
  const callback = `${origin}/ui/auth/${r.name}/callback`;
  if (r.type === 'oidc') return createOidcRealm(r, callback);
  return createSamlRealm(r, callback, r.entityId ?? `${origin}/ui/auth/${r.name}/metadata`);
}

interface DeviceFlowState {
  realm: string;
  binding: string;
  expires: number;
  abort: AbortController;
  state: { state: 'waiting' } | Exclude<DevicePoll, { state: 'waiting' }>;
}

/**
 * `claimGithubAdmin`: record a GitHub sign-in as the first GitHub admin (issue #239), answering the sign-in
 * config with it; undefined when it is not the first. Absent: nobody becomes admin by being first.
 */
export function createSignIn(o: {
  config: AuthConfig; origin: () => string; clock: Clock; maxFlows?: number;
  claimGithubAdmin?: (who: Identity) => AuthConfig | undefined;
  /** Record a gateway identity as the first gateway admin (issue #2996), answering the sign-in config with it; undefined: not. */
  claimGatewayAdmin?: (who: Identity) => AuthConfig | undefined;
  /** The hopper's app (issue #214) the GitHub realms sign in through; default: the shipped one. */
  apps?: HopperApps;
  /** The app's client secret, from the runtime, read at each use (issue #258); undefined: no browser redirect, the device code only. */
  githubClientSecret?: () => string | undefined;
  /** The local accounts (issue #1380); absent: none. */
  accounts?: LocalAccounts;
}): SignIn {
  const apps = o.apps ?? hopperApps({ github: {} });
  const maxFlows = o.maxFlows ?? MAX_FLOWS;
  let config = o.config;
  let forms: FormRealm[] = [];
  /** Each gateway realm that is on, with its role check when its role provider is `check` (issue #2986). */
  let gateways: { realm: GatewayRealm; config: GatewayRealmConfig; roles: RoleCheck | undefined }[] = [];
  // Built on first use: the redirect URIs need the bound port.
  let redirects: Map<string, RedirectRealm> | undefined;
  const on = (): RealmConfig[] => config.realms.filter((r) => r.enabled);
  const build = (): void => {
    forms = on().filter(isFormRealm).map(createLdapRealm);
    gateways = on().filter(isGatewayRealm).map((c) => ({ realm: createGatewayRealm(c), config: c, roles: roleCheckOf(c, () => o.clock.now().getTime()) }));
    redirects = undefined;
  };
  build();
  const redirect = (): Map<string, RedirectRealm> =>
    (redirects ??= new Map(on().filter(isRedirectRealm).map((r) => [r.name, buildRedirect(r, o.origin())] as const)));
  const flows = new Map<string, Flow>();
  const deviceFlows = new Map<string, DeviceFlowState>();
  const deviceRealm = (name: string): DeviceRealmConfig | undefined => on().filter(isDeviceRealm).find((r) => r.name === name);
  const tickets = new Map<string, Ticket>();
  const now = (): number => o.clock.now().getTime();
  const prune = (): void => {
    for (const [k, f] of flows) if (f.expires <= now()) flows.delete(k);
    for (const [k, t] of tickets) if (t.expires <= now()) tickets.delete(k);
    for (const [k, f] of deviceFlows) if (f.expires <= now()) { f.abort.abort('expired'); deviceFlows.delete(k); }
  };
  const sameBinding = (binding: string, hex: string): boolean => BINDING.test(binding) && timingSafeEqual(hash(binding), Buffer.from(hex, 'hex'));

  /** Who a GitHub grant belongs to, their role (null: none), and the connection it becomes. */
  async function grantedTo(r: DeviceRealmConfig, g: Grant): Promise<{ who: Identity; role: UiRole | null; connection: Connection }> {
    const id = await whoIs(apps.github, g.accessToken);
    const who = githubIdentity(r, id);
    // The first person to sign in with GitHub becomes admin (issue #239).
    if (r.type === 'github' && config.githubAdmin === null) {
      const claimed = o.claimGithubAdmin?.(who);
      if (claimed) {
        config = claimed;
        build();
      }
    }
    const connection: Connection = {
      provider: 'github', subject: id.subject, account: id.account, accessToken: g.accessToken,
      ...(g.grantedBy && g.grantedBy !== 'token' ? { grantedBy: g.grantedBy } : {}), // a sign-in's grant is a flow's, never a token's
      ...(g.expiresAt ? { expiresAt: g.expiresAt.toISOString() } : {}),
      ...(g.refreshToken ? { refreshToken: g.refreshToken } : {}),
      ...(g.refreshTokenExpiresAt ? { refreshTokenExpiresAt: g.refreshTokenExpiresAt.toISOString() } : {}),
    };
    return { who, role: roleOf(who) ?? null, connection };
  }

  /** Wait for the provider; then who signed in, their role, and the connection — or why not. */
  async function follow(r: DeviceRealmConfig, f: DeviceFlowState, grant: PendingGrant['grant']): Promise<void> {
    const label = r.label;
    try {
      const { who, role, connection } = await grantedTo(r, await grant(f.abort.signal));
      if (role === null) { f.state = { state: 'failed', status: 403, error: 'signed in, but the sign-in config grants this account no role', who }; return; }
      f.state = { state: 'approved', who, role, connection };
    } catch (e) {
      if (f.abort.signal.aborted) return;
      f.state = { state: 'failed', status: 403, error: `${label} sign-in failed: ${deviceFlowFailure(e)}` };
    }
  }
  /** A role provider's last answer for `who`. */
  const provided = (who: Identity): UiRole | null | undefined => gateways.find((g) => g.config.name === who.realm)?.roles?.last(who.subject);
  const roleOf = (who: Identity): UiRole | null | undefined => roleIn(config, who, o.accounts, provided);
  const accountsRealm = o.accounts && createLocalAccountsRealm(o.accounts);
  // The local accounts first, while there is one.
  const formsNow = (): FormRealm[] => (accountsRealm && o.accounts!.list().length > 0 ? [accountsRealm, ...forms] : forms);

  async function checkGateway(headers: Record<string, string | string[] | undefined>): Promise<GatewayCheckOutcome> {
    const refusals: string[] = [];
    const errors: string[] = [];
    for (const { realm, config: c, roles } of gateways) {
      const r = await realm.check(headers);
      if (r.ok) {
        // The first person a realm with firstAdmin on accepts while no admin exists becomes admin (issue #2996).
        const claimed = c.firstAdmin && config.superAdmins.length === 0 ? o.claimGatewayAdmin?.(r.who) : undefined;
        if (claimed) { config = claimed; build(); console.warn(`hopper: ${realm.label} made ${r.who.realm} ${r.who.subject} admin: the first sign-in while no admin exists (firstAdmin)`); }
        // The first realm that accepts the token decides, even when it grants no role.
        return decideGateway({ realm, config: c, roles, who: r.who, usernameClaim: r.usernameClaim, headers, auth: config, roleOf });
      }
      if ('error' in r) errors.push(`${realm.label}: ${r.error}`); else refusals.push(`${realm.label}: ${r.refused}`);
    }
    return errors.length ? { ok: false, status: 502, error: `the gateway's token could not be checked: ${errors.join('; ')}` } : { ok: false, status: 403, error: refusals.join('; ') || 'no gateway realm is on' };
  }

  const tokens = createTokenCheck({
    checkGateway, gatewayOn: () => gateways.length > 0, githubRealm: () => on().filter(isDeviceRealm)[0],
    whoIs: (token) => whoIs(apps.github, token), roleOf: (who) => roleOf(who) ?? null, now,
  });


  /** The GitHub web flow for this realm, when the app has a client id and the runtime its client secret. */
  const web = (name: string): WebFlow | undefined => {
    const secret = o.githubClientSecret?.();
    if (!secret || !apps.github.clientId) return undefined;
    return webFlow(apps.github, secret, `${o.origin()}/ui/auth/${name}/callback`);
  };

  /** GitHub sent the browser back (the web flow): the grant, who it belongs to, and a ticket holding the connection. */
  async function githubCallback(r: DeviceRealmConfig, cb: RealmCallback): Promise<CallbackOutcome> {
    prune();
    const id = cb.url.searchParams.get('state') ?? undefined;
    const flow = id === undefined ? undefined : flows.get(id);
    if (!flow || flow.realm !== r.name) return { ok: false, status: 400, error: 'unknown or expired sign-in; start again' };
    flows.delete(id!);
    const gh = web(r.name);
    if (!gh) return { ok: false, status: 400, error: `${r.label} sign-in by redirect is off on this hopper; sign in with a code` };
    let out: Awaited<ReturnType<typeof grantedTo>>;
    try {
      out = await grantedTo(r, await gh.finish(cb.url, { verifier: flow.secrets.verifier!, state: flow.secrets.state! }));
    } catch (e) {
      return { ok: false, status: 502, error: `${r.label} sign-in failed: ${(e as Error).message}` };
    }
    if (out.role === null) return { ok: false, status: 403, error: 'signed in, but the sign-in config grants this account no role', who: out.who };
    const ticket = random();
    tickets.set(ticket, { who: out.who, role: out.role, binding: flow.binding, expires: now() + TICKET_MS, connection: out.connection });
    return { ok: true, ticket, who: out.who, role: out.role };
  }

  return {
    get local() { return config.local.enabled; },
    get none() { return config.none?.role ?? null; },
    get password() { return formsNow().length > 0; },
    async checkPassword(username, password) {
      const errors: string[] = [];
      for (const realm of formsNow()) {
        const r = await realm.check(username, password);
        if (r.ok) {
          // The first realm that accepts the password decides, even when it grants no role.
          return r.role === null ? { ok: false, status: 403, error: 'signed in, but the sign-in config grants this account no role', who: r.who } : { ok: true, who: r.who, role: r.role };
        }
        if ('error' in r) errors.push(r.error);
      }
      return errors.length ? { ok: false, status: 502, error: `sign-in could not be checked: ${errors.join('; ')}` } : { ok: false, status: 403, error: 'wrong email, username or password' };
    },
    get gateway() { return gateways.length > 0; },
    checkGateway,
    checkToken: tokens.check,
    origin: o.origin,
    realms: () => on().filter(isRedirectRealm).map((r) => ({ name: r.name, label: r.label, type: r.type })),
    devices: () => {
      const redirect = Boolean(o.githubClientSecret?.() && apps.github.clientId);
      return on().filter(isDeviceRealm).map((r) => ({ name: r.name, label: r.label, type: r.type, ...(redirect ? { redirect } : {}) }));
    },
    async beginDevice(name, binding) {
      const r = deviceRealm(name);
      if (!r) throw new SignInRefused(404, `no realm ${name} to sign in with`);
      if (!BINDING.test(binding)) throw new SignInRefused(400, 'missing or malformed binding');
      const app = apps.github;
      if (!app.clientId) throw new SignInRefused(400, `this hopper has no ${r.label} app to sign in through: set ${CLIENT_ID_VARIABLE.github}`);
      prune();
      while (deviceFlows.size >= maxFlows) { const k = deviceFlows.keys().next().value!; deviceFlows.get(k)?.abort.abort('evicted'); deviceFlows.delete(k); }
      const pending = await deviceFlow(app).start();
      const id = random();
      const f: DeviceFlowState = { realm: name, binding: hash(binding).toString('hex'), expires: pending.expiresAt.getTime(), abort: new AbortController(), state: { state: 'waiting' } };
      deviceFlows.set(id, f);
      void follow(r, f, (signal) => pending.grant(signal));
      return { flow: id, userCode: pending.userCode, verificationUri: pending.verificationUri, expiresAt: pending.expiresAt.toISOString() };
    },
    pollDevice(flow, binding) {
      prune();
      const f = deviceFlows.get(flow);
      if (!f || !sameBinding(binding, f.binding)) return undefined;
      if (f.state.state === 'waiting') return f.state;
      deviceFlows.delete(flow);
      return f.state;
    },
    redirectRealm: (name) => redirect().get(name),
    roleOf,
    providedRole: provided,
    config: () => config,
    apply(next) {
      config = next;
      build();
      tokens.forget();
    },
    async begin(name, binding) {
      const r = redirect().get(name);
      const gh = r ? undefined : (deviceRealm(name) && web(name));
      if (!r && !gh) throw new SignInRefused(404, `no realm ${name} to sign in with`);
      if (!BINDING.test(binding)) throw new SignInRefused(400, 'missing or malformed binding');
      prune();
      // A Map iterates in insertion order: the first key is the oldest flow.
      while (flows.size >= maxFlows) flows.delete(flows.keys().next().value!);
      const id = random();
      const { url, secrets } = r ? await r.start(id) : await gh!.start(id).then((x) => ({ url: x.url, secrets: { verifier: x.verifier, state: id } }));
      flows.set(id, { realm: name, binding: hash(binding).toString('hex'), secrets, expires: now() + FLOW_MS });
      return url;
    },
    async callback(name, cb) {
      const r = redirect().get(name);
      const device = r ? undefined : deviceRealm(name);
      if (device) return githubCallback(device, cb);
      if (!r) return { ok: false, status: 400, error: `no realm ${name} to sign in with` };
      prune();
      const id = r.flowIdOf(cb);
      const flow = id === undefined ? undefined : flows.get(id);
      if (!flow || flow.realm !== name) return { ok: false, status: 400, error: 'unknown or expired sign-in; start again' };
      flows.delete(id!);
      let who: Identity, refreshToken: string | undefined, opkssh: OpksshToken | undefined;
      try {
        ({ who, refreshToken, opkssh } = await r.finish(cb, flow.secrets));
      } catch (e) {
        return { ok: false, status: 502, error: `${r.label} sign-in failed: ${(e as Error).message}` };
      }
      const role = roleOf(who) ?? null;
      if (role === null) return { ok: false, status: 403, error: 'signed in, but the sign-in config grants this account no role', who };
      const ticket = random();
      tickets.set(ticket, { who, role, binding: flow.binding, expires: now() + TICKET_MS, ...(refreshToken ? { refreshToken } : {}), ...(opkssh ? { opkssh } : {}) });
      return { ok: true, ticket, who, role };
    },
    complete(ticket, binding) {
      prune();
      const t = tickets.get(ticket);
      if (!t || !BINDING.test(binding) || !timingSafeEqual(hash(binding), Buffer.from(t.binding, 'hex'))) return undefined;
      tickets.delete(ticket);
      return { who: t.who, role: t.role, ...(t.connection ? { connection: t.connection } : {}), ...(t.refreshToken ? { refreshToken: t.refreshToken } : {}), ...(t.opkssh ? { opkssh: t.opkssh } : {}) };
    },
    exchange: async (realm, refreshToken) => redirect().get(realm)?.exchange?.(refreshToken),
  };
}
