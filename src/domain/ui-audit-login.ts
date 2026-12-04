// A UI audit target's login (issue #3232 part 9, design.md "UI audit loop"). A target names its login by a vault secret of
// the user's (`login.vaultItem`) and the path of its login page (`login.route`, `/login` by default); no setting holds a
// secret. The vault gives that secret to an audit slice only under a person's **login grant**, which Access decides as a
// job's vault grant (`vault_grant#can_grant`, the key `ui-audit-login:<target>`). A grant covers what it was given for —
// the vault secret, the login page, the target's URL, its driver and its browser server —, so a change of where the login
// goes takes it back. The secret holds the login as JSON, `{ "username"?, "password" }`; a reason never quotes it. On the
// login page the explorer fills the form that holds the password field. Pure.
import type { UiElement, UiObservation } from './ui-audit-graph.ts';
import type { UiAuditTarget } from './ui-audit-settings.ts';

export const DEFAULT_LOGIN_ROUTE = '/login';

/** A person's login grant to a target: what it covers (`loginScopeOf`), who gave it and when. */
export interface UiLoginGrant { target: string; scope: string; by: string; at: string }

/** The login of a target, as the vault secret holds it. */
export interface UiLogin { username?: string; password: string }

/** The login form on a login page: the form, its password field, and the user name field before it, if any. */
export interface UiLoginForm { form: UiElement; password: UiElement; username?: UiElement }

/** The key of a target's login grant, as Access decides it (`vault_grant#can_grant`). */
export const loginGrantKey = (target: string): string => `ui-audit-login:${target}`;

export const loginRouteOf = (t: UiAuditTarget): string => t.login?.route ?? DEFAULT_LOGIN_ROUTE;

/** What a login grant to `t` covers: where its login goes. Undefined for a target with no login. */
export function loginScopeOf(t: UiAuditTarget): string | undefined {
  if (!t.login) return undefined;
  const s = t.server;
  return JSON.stringify({
    vaultItem: t.login.vaultItem, route: loginRouteOf(t), baseUrl: t.baseUrl, driver: t.driver,
    server: s ? { endpoint: s.endpoint, template: s.template ?? null, command: s.command ?? null } : null,
  });
}

/** The person's grant to `t` that still covers it, if any. */
export function loginGrantOf(t: UiAuditTarget, grants: readonly UiLoginGrant[]): UiLoginGrant | undefined {
  const scope = loginScopeOf(t);
  return scope === undefined ? undefined : grants.find((g) => g.target === t.name && g.scope === scope);
}

/** The login a vault secret holds, or why not. The reason never quotes the value. */
export function parseLogin(value: string): UiLogin | { error: string } {
  const no = { error: 'the vault secret does not hold a login: JSON with a password and maybe a username, { "username": …, "password": … }' };
  let v: unknown;
  try { v = JSON.parse(value); } catch { return no; }
  if (v === null || typeof v !== 'object' || Array.isArray(v)) return no;
  const o = v as Record<string, unknown>;
  if (Object.keys(o).some((k) => k !== 'username' && k !== 'password')) return no;
  if (typeof o.password !== 'string' || o.password === '') return no;
  if (o.username !== undefined && (typeof o.username !== 'string' || o.username === '')) return no;
  return { ...(o.username !== undefined ? { username: o.username as string } : {}), password: o.password };
}

const PASSWORD = (e: UiElement): boolean => e.kind === 'input' && e.enabled && (e.type ?? '').toLowerCase() === 'password';
const USER_TYPES = new Set(['text', 'email', '']);

/**
 * The login form a page shows: its first enabled password field, the form before it in the page (a page lists its controls
 * in document order, so a form comes before its fields), and the last text or email field between the two.
 */
export function loginFormOf(obs: UiObservation): UiLoginForm | { problem: string } {
  const at = obs.elements.findIndex(PASSWORD);
  if (at < 0) return { problem: 'the login page shows no password field' };
  const before = obs.elements.slice(0, at);
  const formAt = before.map((e) => e.kind).lastIndexOf('form');
  if (formAt < 0) return { problem: 'the password field of the login page is in no form' };
  const username = before.slice(formAt + 1).filter((e) => e.kind === 'input' && e.enabled && USER_TYPES.has((e.type ?? '').toLowerCase())).at(-1);
  return { form: before[formAt]!, password: obs.elements[at]!, ...(username ? { username } : {}) };
}

/** Whether a page still shows a login form: a password field. */
export const loginShown = (obs: UiObservation): boolean => obs.elements.some(PASSWORD);
