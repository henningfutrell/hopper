// The login step of an audit slice (issue #3232 part 9, design.md "UI audit loop"): the vault item is read only under a
// person's login grant, then the explorer opens the login page, fills the form's fields through the driver's `fillSecret`
// and sends the form, only when the safe-action guard allows it. The value goes to the browser and nowhere else: never to an
// observation, a reason or a log.
//
// Feature: an audit slice logs in to its target
//   Scenario: with a grant, the vault item is read for the target; with none, or one the target outgrew, it is not read
//   Scenario: the login form is filled and sent; the slice goes on in that browser session
//   Scenario: a driver with no fillSecret, a page with no login form, a form the guard denies, or a login that did not go
//     through stops the login with its reason, which never holds the value
import { describe, expect, it } from 'vitest';
import type { BrowserDriver, UiAction, UiElement, UiObservation } from '../../src/domain/ui-audit-graph.ts';
import { loginScopeOf } from '../../src/domain/ui-audit-login.ts';
import { parseUiAuditSettings, type UiAuditTarget } from '../../src/domain/ui-audit-settings.ts';
import { logIn, loginSecret } from '../../src/ui-audit/login.ts';

const BASE = 'https://shop.example.test';
const PASSWORD = 'pw-never-shown-1';
function target(over: Record<string, unknown> = {}): UiAuditTarget {
  const r = parseUiAuditSettings({ targets: [{ name: 'shop', baseUrl: BASE, login: { vaultItem: 'SHOP_LOGIN' }, server: { endpoint: 'ws://browser.audit.svc:3000/' }, ...over }] });
  if ('error' in r) throw new Error(r.error);
  return r.settings.targets[0]!;
}
const el = (over: Partial<UiElement> & Pick<UiElement, 'selector' | 'kind'>): UiElement => ({ name: '', enabled: true, ...over });
const FORM = el({ selector: 'form#login', kind: 'form', name: 'login', method: 'post', formAction: `${BASE}/session` });
const USER = el({ selector: '#user', kind: 'input', type: 'email', name: 'Email' });
const PASS = el({ selector: '#pass', kind: 'input', type: 'password', name: 'Password' });
const page = (path: string, elements: UiElement[], status = 200): UiObservation => ({
  url: `${BASE}${path}`, status, title: path, loadMs: 5, consoleErrors: [], failedRequests: [], overflowX: false, a11y: [], elements,
});

function fakeDriver(o: { login?: UiElement[]; after?: UiObservation; fill?: boolean } = {}) {
  const calls: string[] = [];
  const driver: BrowserDriver = {
    async open(url) { calls.push(`open ${url}`); return page(new URL(url).pathname, o.login ?? [FORM, USER, PASS]); },
    async act(a: UiAction) { calls.push(`${a.verb} ${a.selector}`); return o.after ?? page('/', []); },
    async close() { calls.push('close'); },
    ...(o.fill === false ? {} : { async fillSecret(selector: string, value: string) { calls.push(`fillSecret ${selector} ${value.length}`); } }),
  };
  return { driver, calls };
}

describe('the login step of an audit slice (issue #3232 part 9)', () => {
  it('reads the vault item only under a grant that still covers the target', async () => {
    const t = target(), asks: unknown[] = [];
    const secret = async (ask: unknown) => { asks.push(ask); return { value: JSON.stringify({ password: PASSWORD }) }; };
    const grant = { target: 'shop', scope: loginScopeOf(t)!, by: 'Pat', at: '2026-12-04T10:00:00.000Z' };
    expect(await loginSecret({ grants: () => [], secret }, t)).toEqual({ refused: expect.stringContaining('no login grant') });
    expect(await loginSecret({ grants: () => [{ ...grant, scope: 'another' }], secret }, t)).toEqual({ refused: expect.stringContaining('no login grant') });
    expect(asks).toEqual([]);
    expect(await loginSecret({ grants: () => [grant], secret }, t)).toEqual({ value: JSON.stringify({ password: PASSWORD }) });
    expect(asks).toEqual([{ name: 'SHOP_LOGIN', target: 'shop' }]);
    const boxed = target({ server: { endpoint: 'ws://127.0.0.1:3000/', template: 'browser', command: 'serve' } });
    await loginSecret({ grants: () => [{ ...grant, scope: loginScopeOf(boxed)! }], secret }, boxed);
    expect(asks[1]).toEqual({ name: 'SHOP_LOGIN', target: 'shop', template: 'browser' });
  });

  it('fills the login form and sends it', async () => {
    const d = fakeDriver();
    await logIn(d.driver, target(), { username: 'qa@example.test', password: PASSWORD });
    expect(d.calls).toEqual([`open ${BASE}/login`, 'fillSecret #user 15', `fillSecret #pass ${PASSWORD.length}`, 'submit form#login']);
    const routed = fakeDriver();
    await logIn(routed.driver, target({ baseUrl: `${BASE}/app`, login: { vaultItem: 'SHOP_LOGIN', route: '/account/sign-in' } }), { password: PASSWORD });
    expect(routed.calls).toEqual([`open ${BASE}/app/account/sign-in`, `fillSecret #pass ${PASSWORD.length}`, 'submit form#login']);
  });

  it('stops with a reason that never holds the value', async () => {
    const cases: [ReturnType<typeof fakeDriver>, RegExp][] = [
      [fakeDriver({ fill: false }), /cannot fill a login/],
      [fakeDriver({ login: [] }), /no password field/],
      [fakeDriver({ login: [{ ...FORM, formAction: 'https://other.example.test/session' }, PASS] }), /guard denies.*off origin/],
      [fakeDriver({ after: page('/login', [FORM, PASS]) }), /did not go through/],
      [fakeDriver({ after: page('/session', [], 401) }), /did not go through: .*401/],
    ];
    for (const [d, why] of cases) {
      const e = await logIn(d.driver, target(), { username: 'qa@example.test', password: PASSWORD }).then(() => undefined, (x: unknown) => x as Error);
      expect(e?.message).toMatch(why);
      expect(e?.message).not.toContain(PASSWORD);
      expect(e?.message).not.toContain('qa@example.test');
    }
    const down = fakeDriver();
    down.driver.open = async (url) => page(new URL(url).pathname, [], 503);
    await expect(logIn(down.driver, target(), { password: PASSWORD })).rejects.toThrow(/login page \/login answered 503/);
  });
});
