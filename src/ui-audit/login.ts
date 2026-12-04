// The login step of an audit slice (issue #3232 part 9, design.md "UI audit loop"). Before its browser server starts, the
// runner reads the target's login from the vault (`loginSecret`): only under a person's login grant that still covers the
// target, never otherwise. Once the session is open, the explorer logs in (`logIn`): it opens the login page, finds the form
// of its password field, asks the safe-action guard (`guardLoginSubmit`), fills the fields through the driver's
// `fillSecret`, sends the form, and checks that the login form is gone. The session's cookies stay in the browser, in its
// box or on Kubernetes, and end with the slice. The value goes to the browser only: never to a visit, a log or a reason.
import { guardLoginSubmit } from '../domain/ui-audit-guard.ts';
import type { BrowserDriver } from '../domain/ui-audit-graph.ts';
import { loginFormOf, loginGrantOf, loginRouteOf, loginShown, type UiLogin, type UiLoginGrant } from '../domain/ui-audit-login.ts';
import type { UiAuditTarget } from '../domain/ui-audit-settings.ts';

/** What the vault is asked for a target's login: its secret, for the target, and the template of its browser box, if any. */
export interface LoginSecretAsk { name: string; target: string; template?: string }

export interface LoginSecretOptions {
  /** The login grants a person gave, as kept. */
  grants(): readonly UiLoginGrant[];
  /** The vault's step delivery of the user's secret `name`. */
  secret(ask: LoginSecretAsk): Promise<{ value: string } | { refused: string }>;
}

/** The target's login from the vault, or why not: no grant covers the target as it is now. */
export async function loginSecret(o: LoginSecretOptions, t: UiAuditTarget): Promise<{ value: string } | { refused: string }> {
  if (!t.login) return { refused: `target ${t.name} names no login` };
  if (!loginGrantOf(t, o.grants())) {
    return { refused: `target ${t.name} has no login grant for its login as it is now: a person grants it in Settings → UI audit` };
  }
  return o.secret({ name: t.login.vaultItem, target: t.name, ...(t.server?.template ? { template: t.server.template } : {}) });
}

/** Logs in to `t` in the driver's session; throws with the reason, which never holds the login. */
export async function logIn(driver: BrowserDriver, t: UiAuditTarget, login: UiLogin): Promise<void> {
  const fill = driver.fillSecret?.bind(driver);
  if (!fill) throw new Error(`the ${t.driver} browser driver cannot fill a login (it has no fillSecret)`);
  const route = loginRouteOf(t);
  const page = await driver.open(`${t.baseUrl}${route}`);
  if (page.status === 0 || page.status >= 400) throw new Error(`its login page ${route} answered ${page.status}`);
  const found = loginFormOf(page);
  if ('problem' in found) throw new Error(`${found.problem} (${route})`);
  const verdict = guardLoginSubmit(found.form, t.baseUrl, { allow: t.allow, deny: t.deny, allowOrigins: t.allowOrigins });
  if (!verdict.allowed) throw new Error(`the safe-action guard denies sending the login form: ${verdict.reason}`);
  if (found.username && login.username !== undefined) await fill(found.username.selector, login.username);
  await fill(found.password.selector, login.password);
  const after = await driver.act({ verb: 'submit', selector: found.form.selector });
  if (after.status >= 400) throw new Error(`the login did not go through: it answered ${after.status}`);
  if (loginShown(after)) throw new Error('the login did not go through: the login form is still shown');
}
