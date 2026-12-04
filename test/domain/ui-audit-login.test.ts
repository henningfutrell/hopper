// A UI audit target's login (issue #3232 part 9, design.md "UI audit loop"): what a person's login grant covers, how the
// vault item's value is read, and which form on the login page the explorer fills. Pure.
//
// Feature: the login of a UI audit target
//   Scenario: a login grant holds only while the target's login, URL, driver and browser server stay as granted
//   Scenario: the vault item holds the login as JSON; any other value is refused, and the reason never quotes it
//   Scenario: the login form is the form of the page's password field; its user name field is the text field before it
//   Scenario: the guard lets the login form be sent only on the target's origin, and never with a destructive word
import { describe, expect, it } from 'vitest';
import { guardLoginSubmit } from '../../src/domain/ui-audit-guard.ts';
import type { UiElement, UiObservation } from '../../src/domain/ui-audit-graph.ts';
import { loginFormOf, loginGrantKey, loginGrantOf, loginRouteOf, loginScopeOf, loginShown, parseLogin } from '../../src/domain/ui-audit-login.ts';
import { parseUiAuditSettings, type UiAuditTarget } from '../../src/domain/ui-audit-settings.ts';

const BASE = 'https://shop.example.test';
function target(over: Record<string, unknown> = {}): UiAuditTarget {
  const r = parseUiAuditSettings({ targets: [{ name: 'shop', baseUrl: BASE, login: { vaultItem: 'SHOP_LOGIN' }, server: { endpoint: 'ws://browser.audit.svc:3000/' }, ...over }] });
  if ('error' in r) throw new Error(r.error);
  return r.settings.targets[0]!;
}

const el = (over: Partial<UiElement> & Pick<UiElement, 'selector' | 'kind'>): UiElement => ({ name: '', enabled: true, ...over });
const page = (elements: UiElement[], path = '/login'): UiObservation => ({
  url: `${BASE}${path}`, status: 200, title: 'Sign in', loadMs: 5, consoleErrors: [], failedRequests: [], overflowX: false, a11y: [], elements,
});
const SEARCH = el({ selector: '#q', kind: 'input', type: 'search', name: 'Search' });
const FORM = el({ selector: 'form#login', kind: 'form', name: 'login', method: 'post', formAction: `${BASE}/session` });
const USER = el({ selector: '#user', kind: 'input', type: 'email', name: 'Email' });
const PASS = el({ selector: '#pass', kind: 'input', type: 'password', name: 'Password' });

describe('the login of a UI audit target (issue #3232 part 9)', () => {
  it('takes a login route in the settings, `/login` when none is named', () => {
    expect(target().login).toEqual({ vaultItem: 'SHOP_LOGIN' });
    expect(loginRouteOf(target())).toBe('/login');
    expect(loginRouteOf(target({ login: { vaultItem: 'SHOP_LOGIN', route: '/account/sign-in' } }))).toBe('/account/sign-in');
    for (const route of ['login', '/a?b', 'https://x.test/login', `/${'a'.repeat(200)}`]) {
      expect(parseUiAuditSettings({ targets: [{ name: 'shop', baseUrl: BASE, login: { vaultItem: 'SHOP_LOGIN', route } }] })).toEqual({ error: expect.stringContaining('login') });
    }
    // The vault item is named as the vault names a secret of the user's: no `system/` or `shared/` secret, no path.
    for (const vaultItem of ['shop/login', 'system/github', '1login']) {
      expect(parseUiAuditSettings({ targets: [{ name: 'shop', baseUrl: BASE, login: { vaultItem } }] })).toEqual({ error: expect.stringContaining('vaultItem') });
    }
  });

  it('keeps a grant only while what it covers stays as granted', () => {
    const t = target();
    const grant = { target: 'shop', scope: loginScopeOf(t)!, by: 'Pat', at: '2026-12-04T10:00:00.000Z' };
    expect(loginGrantKey('shop')).toBe('ui-audit-login:shop');
    expect(loginGrantOf(t, [grant])).toEqual(grant);
    expect(loginScopeOf(target({ login: undefined }))).toBeUndefined();
    expect(loginGrantOf(target({ login: undefined }), [grant])).toBeUndefined();
    for (const over of [
      { login: { vaultItem: 'SHOP_OTHER' } }, { login: { vaultItem: 'SHOP_LOGIN', route: '/sign-in' } }, { baseUrl: 'https://evil.example.test' },
      { server: { endpoint: 'ws://other.audit.svc:3000/' } }, { server: { endpoint: 'ws://127.0.0.1:3000/', template: 'browser', command: 'serve' } },
    ]) expect(loginGrantOf(target(over), [grant])).toBeUndefined();
    // What a slice does not send the login to does not take the grant back.
    expect(loginGrantOf(target({ everyMinutes: 15, deny: ['export'], budget: { steps: 9 } }), [grant])).toEqual(grant);
  });

  it('reads the vault item as JSON, a password and maybe a user name; a reason never quotes the value', () => {
    expect(parseLogin('{"username":"qa@example.test","password":"pw-1"}')).toEqual({ username: 'qa@example.test', password: 'pw-1' });
    expect(parseLogin('{"password":"pw-1"}')).toEqual({ password: 'pw-1' });
    for (const bad of ['pw-secret-1', '{"username":"u"}', '{"password":""}', '{"password":"pw-secret-1","extra":1}', '{"password":7}', '["pw-secret-1"]']) {
      const r = parseLogin(bad);
      expect(r).toEqual({ error: expect.any(String) });
      expect(JSON.stringify(r)).not.toContain('pw-secret-1');
    }
  });

  it('finds the form of the password field, and the text field before it', () => {
    expect(loginFormOf(page([SEARCH, FORM, USER, PASS, el({ selector: '#go', kind: 'button', name: 'Sign in' })]))).toEqual({ form: FORM, username: USER, password: PASS });
    expect(loginFormOf(page([FORM, PASS]))).toEqual({ form: FORM, password: PASS });
    // The search field is in another form before it: not the user name field.
    expect(loginFormOf(page([el({ selector: 'form#s', kind: 'form', name: 's' }), SEARCH, FORM, PASS]))).toEqual({ form: FORM, password: PASS });
    expect(loginFormOf(page([SEARCH]))).toEqual({ problem: expect.stringContaining('no password field') });
    expect(loginFormOf(page([PASS]))).toEqual({ problem: expect.stringContaining('no form') });
    expect(loginFormOf(page([FORM, { ...PASS, enabled: false }]))).toEqual({ problem: expect.stringContaining('no password field') });
    expect(loginShown(page([FORM, PASS]))).toBe(true);
    expect(loginShown(page([SEARCH], '/'))).toBe(false);
  });

  it('lets the login form be sent only on the target\'s origin and with no destructive word', () => {
    const policy = { allow: [], deny: [], allowOrigins: [] };
    expect(guardLoginSubmit(FORM, BASE, policy)).toEqual({ allowed: true });
    expect(guardLoginSubmit({ ...FORM, formAction: undefined }, BASE, policy)).toEqual({ allowed: true });
    expect(guardLoginSubmit({ ...FORM, formAction: 'https://sso.example.test/login' }, BASE, policy)).toEqual({ allowed: false, reason: 'off origin' });
    expect(guardLoginSubmit({ ...FORM, formAction: 'https://sso.example.test/login' }, BASE, { ...policy, allowOrigins: ['https://sso.example.test'] })).toEqual({ allowed: true });
    expect(guardLoginSubmit({ ...FORM, formAction: `${BASE}/account/delete` }, BASE, policy)).toEqual({ allowed: false, reason: 'deny list: delete' });
    expect(guardLoginSubmit(FORM, BASE, { ...policy, deny: ['submit:session'] })).toEqual({ allowed: false, reason: 'deny list: session' });
    expect(guardLoginSubmit({ ...FORM, enabled: false }, BASE, policy)).toEqual({ allowed: false, reason: 'not enabled' });
    expect(guardLoginSubmit({ ...FORM, formAction: 'javascript:alert(1)' }, BASE, policy)).toEqual({ allowed: false, reason: 'not a web form' });
  });
});
