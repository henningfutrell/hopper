// The UI audit settings (issue #3232, design.md "UI audit loop"): off until a target is set, sensible defaults, Playwright
// the default driver, Puppeteer and Selenium each off until an admin turns it on, and no secret in a setting.
import { describe, expect, it } from 'vitest';
import { DEFAULT_UI_AUDIT_SETTINGS, parseUiAuditSettings, UI_AUDIT_CHECKS, uiAuditDue } from '../../src/domain/ui-audit-settings.ts';

describe('UI audit settings', () => {
  it('runs nothing by default: no target', () => {
    expect(DEFAULT_UI_AUDIT_SETTINGS).toEqual({ on: true, drivers: { puppeteer: false, selenium: false }, targets: [] });
  });

  it('fills a target with the defaults', () => {
    const r = parseUiAuditSettings({ targets: [{ name: 'app', baseUrl: 'https://app.example.test/' }] });
    expect(r).toEqual({ settings: { on: true, drivers: { puppeteer: false, selenium: false }, targets: [{
      name: 'app', baseUrl: 'https://app.example.test', on: true, everyMinutes: 60, budget: { seconds: 300, steps: 50, depth: 6 },
      checks: [...UI_AUDIT_CHECKS], driver: 'playwright', allow: [], deny: [], allowOrigins: [], slowMs: 3000,
    }] } });
  });

  it('takes a driver only when it is turned on', () => {
    const target = { name: 'app', baseUrl: 'https://app.example.test', driver: 'puppeteer' };
    expect(parseUiAuditSettings({ targets: [target] })).toEqual({ error: 'target app: the driver puppeteer is off' });
    expect(parseUiAuditSettings({ drivers: { puppeteer: true }, targets: [target] })).toMatchObject({ settings: { targets: [{ driver: 'puppeteer' }] } });
    expect(parseUiAuditSettings({ targets: [{ ...target, driver: 'cypress' }] })).toMatchObject({ error: expect.stringContaining('driver') });
  });

  it('a target names any UI check instance by its name in the plugins config (issue #3294 part 5)', () => {
    const r = parseUiAuditSettings({ targets: [{ name: 'app', baseUrl: 'https://app.example.test', checks: ['layout', 'title', 'title'] }] });
    expect(r).toMatchObject({ settings: { targets: [{ checks: ['layout', 'title'] }] } });
  });

  it('refuses a bad name, URL, check, budget or a name twice', () => {
    const ok = { name: 'app', baseUrl: 'https://app.example.test' };
    expect(parseUiAuditSettings({ targets: [{ ...ok, name: 'App!' }] })).toMatchObject({ error: expect.stringContaining('name') });
    expect(parseUiAuditSettings({ targets: [{ ...ok, baseUrl: 'ftp://x' }] })).toMatchObject({ error: expect.stringContaining('baseUrl') });
    expect(parseUiAuditSettings({ targets: [{ ...ok, baseUrl: 'https://user:pw@app.example.test' }] })).toMatchObject({ error: expect.stringContaining('baseUrl') });
    expect(parseUiAuditSettings({ targets: [{ ...ok, checks: ['spelling!'] }] })).toMatchObject({ error: expect.stringContaining('spelling!') });
    expect(parseUiAuditSettings({ targets: [{ ...ok, checks: ['advisor'] }] })).toMatchObject({ error: expect.stringContaining('advisor') });
    expect(parseUiAuditSettings({ targets: [{ ...ok, checks: Array.from({ length: 51 }, (_, i) => `c${i}`) }] })).toMatchObject({ error: expect.stringContaining('at most 50') });
    expect(parseUiAuditSettings({ targets: [{ ...ok, budget: { steps: 0 } }] })).toMatchObject({ error: expect.stringContaining('steps') });
    expect(parseUiAuditSettings({ targets: [ok, ok] })).toMatchObject({ error: expect.stringContaining('twice') });
  });

  it('names the login by its vault item only', () => {
    const r = parseUiAuditSettings({ targets: [{ name: 'app', baseUrl: 'https://app.example.test', login: { vaultItem: 'app-login' } }] });
    expect(r).toMatchObject({ settings: { targets: [{ login: { vaultItem: 'app-login' } }] } });
    expect(parseUiAuditSettings({ targets: [{ name: 'app', baseUrl: 'https://app.example.test', login: { password: 'x' } }] })).toMatchObject({ error: expect.stringContaining('vaultItem') });
  });

  it('names the advisor plugin instances it asks (issue #3293): absent, every advisor; an empty list, none', () => {
    const ok = { name: 'app', baseUrl: 'https://app.example.test' };
    expect(parseUiAuditSettings({ targets: [ok] })).not.toMatchObject({ settings: { targets: [{ advisors: expect.anything() }] } });
    expect(parseUiAuditSettings({ targets: [{ ...ok, advisors: ['designer', 'a11y.review'] }] })).toMatchObject({ settings: { targets: [{ advisors: ['designer', 'a11y.review'] }] } });
    expect(parseUiAuditSettings({ targets: [{ ...ok, advisors: [] }] })).toMatchObject({ settings: { targets: [{ advisors: [] }] } });
    expect(parseUiAuditSettings({ targets: [{ ...ok, advisors: 'designer' }] })).toMatchObject({ error: expect.stringContaining('advisors') });
    expect(parseUiAuditSettings({ targets: [{ ...ok, advisors: ['Bad Name!'] }] })).toMatchObject({ error: expect.stringContaining('advisors') });
  });

  it('names a deploy fingerprint by a monitor plugin instance and its target (part 5)', () => {
    const ok = { name: 'app', baseUrl: 'https://app.example.test' };
    expect(parseUiAuditSettings({ targets: [{ ...ok, deploy: { monitor: 'deploys', target: '/version.json' } }] }))
      .toMatchObject({ settings: { targets: [{ deploy: { monitor: 'deploys', target: '/version.json' } }] } });
    expect(parseUiAuditSettings({ targets: [{ ...ok, deploy: { monitor: 'deploys' } }] })).toMatchObject({ error: expect.stringContaining('deploy') });
    expect(parseUiAuditSettings({ targets: [{ ...ok, deploy: { monitor: 'Bad Name!', target: '/v' } }] })).toMatchObject({ error: expect.stringContaining('deploy') });
    expect(parseUiAuditSettings({ targets: [{ ...ok, deploy: { monitor: 'deploys', target: '/v', token: 'x' } }] })).toMatchObject({ error: expect.stringContaining('deploy') });
  });

  it('names where its browser runs: a browser server on Kubernetes, or a box the hopper starts (part 6)', () => {
    const ok = { name: 'app', baseUrl: 'https://app.example.test' };
    expect(parseUiAuditSettings({ targets: [{ ...ok, server: { endpoint: 'ws://browser.audit.svc:3000/' } }] }))
      .toMatchObject({ settings: { targets: [{ server: { endpoint: 'ws://browser.audit.svc:3000/' } }] } });
    const box = { template: 'browser', command: 'node /srv/browser-service.js', endpoint: 'http://127.0.0.1:9323/' };
    expect(parseUiAuditSettings({ targets: [{ ...ok, server: box }] })).toMatchObject({ settings: { targets: [{ server: box }] } });
    // A box's server listens inside the box: on 127.0.0.1 with its port.
    expect(parseUiAuditSettings({ targets: [{ ...ok, server: { ...box, endpoint: 'http://browser:9323/' } }] })).toMatchObject({ error: expect.stringContaining('127.0.0.1') });
    expect(parseUiAuditSettings({ targets: [{ ...ok, server: { ...box, endpoint: 'http://127.0.0.1/' } }] })).toMatchObject({ error: expect.stringContaining('port') });
    expect(parseUiAuditSettings({ targets: [{ ...ok, server: { template: 'browser', endpoint: 'http://127.0.0.1:9323/' } }] })).toMatchObject({ error: expect.stringContaining('command') });
    expect(parseUiAuditSettings({ targets: [{ ...ok, server: { ...box, template: 'Bad Name!' } }] })).toMatchObject({ error: expect.stringContaining('template') });
    expect(parseUiAuditSettings({ targets: [{ ...ok, server: { endpoint: 'ftp://browser/' } }] })).toMatchObject({ error: expect.stringContaining('endpoint') });
    expect(parseUiAuditSettings({ targets: [{ ...ok, server: { endpoint: 'ws://u:p@browser:3000/' } }] })).toMatchObject({ error: expect.stringContaining('endpoint') });
    expect(parseUiAuditSettings({ targets: [{ ...ok, server: { endpoint: 'ws://browser:3000/', image: 'x' } }] })).toMatchObject({ error: expect.stringContaining('server') });
  });

  it('a target is due when on, the loop is on, and its cadence passed since its last run', () => {
    const s = parseUiAuditSettings({ targets: [{ name: 'app', baseUrl: 'https://app.example.test', everyMinutes: 30 }] });
    if (!('settings' in s)) throw new Error(s.error);
    const t = s.settings.targets[0]!, now = new Date('2026-12-04T12:00:00.000Z');
    expect(uiAuditDue(s.settings, t, undefined, now)).toBe(true);
    expect(uiAuditDue(s.settings, t, '2026-12-04T11:45:00.000Z', now)).toBe(false);
    expect(uiAuditDue(s.settings, t, '2026-12-04T11:30:00.000Z', now)).toBe(true);
    expect(uiAuditDue({ ...s.settings, on: false }, t, undefined, now)).toBe(false);
    expect(uiAuditDue(s.settings, { ...t, on: false }, undefined, now)).toBe(false);
  });
});
