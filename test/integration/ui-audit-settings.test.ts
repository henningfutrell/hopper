// Issue #3232 part 2, through the real daemon and its HTTP server: the UI audit loop's settings, kept in the database and
// set through the UI session, and each target's coverage read from the UI graph.
//
// Feature: the UI audit loop is configurable, and its coverage is visible
//   Scenario: a fresh hopper answers the loop on, no target, Playwright only
//   Scenario: an admin sets a target; the next read answers it and its coverage, recorded once, with no restart
//   Scenario: a target with a bad URL, a driver that is off, or a login with more than its vault item is refused
//   Scenario: a person grants a target its login after Access; a change of where the login goes takes the grant back; the
//     vault gives the login item for the target, recorded with no value (part 9)
import { afterEach, describe, expect, it } from 'vitest';
import type { UiCoverage } from '../../src/domain/ui-audit-coverage.ts';
import type { UiAuditSettings } from '../../src/domain/ui-audit-settings.ts';
import { rootState } from '../../src/domain/ui-audit-graph.ts';
import { ADMIN_ID } from '../../src/domain/types.ts';
import { startTestApp, tempDbPath, type TestApp } from '../support/app.ts';
import { KEY } from '../support/webhooks.ts';

const apps: TestApp[] = [];
const cleanups: (() => void)[] = [];

/** `vault`: the master key, so the vault keeps a secret; `noAccess`: no OpenFGA, so Access cannot be asked. */
async function boot(o: { vault?: boolean; noAccess?: boolean } = {}): Promise<TestApp> {
  const db = tempDbPath();
  cleanups.push(db.cleanup);
  const a = await startTestApp({ dbPath: db.dbPath, ...(o.vault ? { secrets: { HOPPER_MASTER_KEY: KEY } } : {}), ...(o.noAccess ? { seams: { authorizationServer: undefined } } : {}) });
  apps.push(a);
  return a;
}

afterEach(async () => {
  for (const a of apps.splice(0)) await a.stop();
  for (const c of cleanups.splice(0)) c();
});

type View = { settings: UiAuditSettings; coverage: UiCoverage[]; logins: { target: string; vaultItem: string; route: string; grant?: { by: string; at: string } }[] };
const read = async (a: TestApp) => (await a.api<View>('GET', '/api/ui-audit')).body;
const TARGET = { name: 'shop', baseUrl: 'https://shop.example.test/app/', everyMinutes: 30, budget: { steps: 20 }, deny: ['Archive'], login: { vaultItem: 'SHOP_LOGIN' } };

describe('the UI audit settings (issue #3232 part 2)', () => {
  it('are the defaults on a fresh hopper: no target, so nothing runs', async () => {
    const a = await boot();
    expect(await read(a)).toEqual({ settings: { on: true, drivers: { puppeteer: false, selenium: false }, targets: [] }, coverage: [], logins: [] });
  });

  it('are set by an admin, read back with each target\'s coverage, and recorded once', async () => {
    const a = await boot();
    const token = await a.login();
    const set = await a.ui<View>('/ui/api/ui-audit', { targets: [TARGET] }, { token });
    expect(set.status).toBe(200);
    expect(set.body.settings.targets[0]).toMatchObject({ name: 'shop', baseUrl: 'https://shop.example.test/app', everyMinutes: 30, budget: { seconds: 300, steps: 20, depth: 6 }, driver: 'playwright', deny: ['archive'], login: { vaultItem: 'SHOP_LOGIN' } });
    a.user(ADMIN_ID).store.uiGraph.putStates([{ ...rootState('shop', '2026-12-04T00:00:00.000Z'), visits: 1, lastVisitedAt: '2026-12-04T01:00:00.000Z' }]);
    const v = await read(a);
    expect(v.settings.targets.map((t) => t.name)).toEqual(['shop']);
    expect(v.coverage).toEqual([expect.objectContaining({ target: 'shop', on: true, states: 1, visited: 1, frontier: ['/'] })]);
    const changes = await a.events('types=ui_audit.changed');
    expect(changes.map((e) => e.data)).toEqual([expect.objectContaining({ on: true, targets: ['shop'], off: [], drivers: ['playwright'] })]);
  });

  it('turn a driver on before a target may use it, and the loop off', async () => {
    const a = await boot();
    const token = await a.login();
    const selenium = { ...TARGET, driver: 'selenium' };
    expect((await a.ui('/ui/api/ui-audit', { targets: [selenium] }, { token })).status).toBe(400);
    const set = await a.ui<View>('/ui/api/ui-audit', { on: false, drivers: { selenium: true }, targets: [selenium] }, { token });
    expect(set.status).toBe(200);
    expect((await read(a)).settings).toMatchObject({ on: false, drivers: { puppeteer: false, selenium: true } });
  });

  it('refuse a bad URL, a login with more than its vault item, and a target named twice', async () => {
    const a = await boot();
    const token = await a.login();
    for (const targets of [
      [{ ...TARGET, baseUrl: 'https://user:pw@shop.example.test' }],
      [{ ...TARGET, login: { vaultItem: 'SHOP_LOGIN', password: 'x' } }],
      [TARGET, TARGET],
    ]) {
      const r = await a.ui<{ error: string }>('/ui/api/ui-audit', { targets }, { token });
      expect(r.status).toBe(400);
    }
    expect((await read(a)).settings.targets).toEqual([]);
  });

  it('grant a target its login after Access; a change of where it goes takes it back; the vault gives it for the target (part 9)', async () => {
    const a = await boot({ vault: true });
    const token = await a.login();
    const grantOf = (body: unknown) => a.ui<View & { error?: string }>('/ui/api/ui-audit/login-grants', body, { token });
    expect((await grantOf({ target: 'shop', action: 'grant' })).status).toBe(404);
    expect((await a.ui('/ui/api/ui-audit', { targets: [TARGET, { name: 'docs', baseUrl: 'https://docs.example.test' }] }, { token })).status).toBe(200);
    expect((await grantOf({ target: 'docs', action: 'grant' })).status).toBe(409);
    expect((await read(a)).logins).toEqual([{ target: 'shop', vaultItem: 'SHOP_LOGIN', route: '/login' }]);

    const granted = await grantOf({ target: 'shop', action: 'grant' });
    expect(granted.status).toBe(200);
    expect(granted.body.logins).toEqual([{ target: 'shop', vaultItem: 'SHOP_LOGIN', route: '/login', grant: { by: expect.any(String), at: expect.any(String) } }]);
    expect((await a.events('types=ui_audit.login_granted')).map((e) => e.data)).toEqual([{ by: expect.any(String), target: 'shop', vaultItem: 'SHOP_LOGIN' }]);

    // Where the login goes changed: the grant no longer holds.
    expect((await a.ui('/ui/api/ui-audit', { targets: [{ ...TARGET, baseUrl: 'https://other.example.test' }] }, { token })).status).toBe(200);
    expect((await read(a)).logins[0]!.grant).toBeUndefined();
    expect((await a.ui('/ui/api/ui-audit', { targets: [TARGET] }, { token })).status).toBe(200);
    expect((await read(a)).logins[0]!.grant).toBeDefined();
    expect((await grantOf({ target: 'shop', action: 'revoke' })).body.logins[0]!.grant).toBeUndefined();
    expect((await a.events('types=ui_audit.login_revoked')).map((e) => e.data)).toEqual([{ by: expect.any(String), target: 'shop' }]);
    expect((await grantOf({ target: 'shop', action: 'revoke' })).status).toBe(409);

    // The vault gives the item for the target, and records it with no value.
    expect((await a.ui('/ui/api/vault', { action: 'set', name: 'SHOP_LOGIN', value: '{"password":"pw-kept-1"}' }, { token })).status).toBe(200);
    expect(await a.user(ADMIN_ID).vault.forStep({ name: 'SHOP_LOGIN', host: 'ui-audit:shop', uiAudit: 'shop' })).toEqual({ value: '{"password":"pw-kept-1"}' });
    const delivered = await a.events('types=vault.step_delivered');
    expect(delivered.map((e) => e.data)).toEqual([{ name: 'SHOP_LOGIN', host: 'ui-audit:shop', uiAudit: 'shop' }]);
    expect(JSON.stringify(delivered)).not.toContain('pw-kept-1');
  });

  it('refuse a login grant when Access cannot be asked', async () => {
    const a = await boot({ noAccess: true });
    const token = await a.login();
    expect((await a.ui('/ui/api/ui-audit', { targets: [TARGET] }, { token })).status).toBe(200);
    expect((await a.ui('/ui/api/ui-audit/login-grants', { target: 'shop', action: 'grant' }, { token })).status).toBe(503);
    expect((await read(a)).logins[0]!.grant).toBeUndefined();
  });
});
