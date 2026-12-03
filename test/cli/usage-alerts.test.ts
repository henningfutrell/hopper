// `hopper usage alerts` (issue #3023): the call the operator CLI makes, before any daemon. It reads GET /api/usage/alerts,
// acknowledges or snoozes one alert, and reads or replaces the rules, as the UI and an agent do.
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { usageCall } from '../../src/cli-operator-usage.ts';

describe('hopper usage alerts (issue #3023)', () => {
  it('reads the open alerts, or with the state, rule and job it is given', () => {
    expect(usageCall(['alerts'])).toEqual({ role: 'viewer', path: '/api/usage/alerts' });
    expect(usageCall(['alerts', '--state', 'all', '--rule', 'budget', '--job', 'j1']))
      .toEqual({ role: 'viewer', path: '/api/usage/alerts?state=all&rule=budget&job=j1' });
  });

  it('acknowledges or snoozes one alert', async () => {
    const ack = usageCall(['alerts', 'ack', 'a1']);
    expect(ack).toMatchObject({ role: 'operator', path: '/ui/api/usage-alerts/a1' });
    expect(await ack.body!(async () => undefined)).toEqual({ action: 'acknowledge' });
    const snooze = usageCall(['alerts', 'snooze', 'a1', '--minutes', '90']);
    expect(await snooze.body!(async () => undefined)).toEqual({ action: 'snooze', minutes: 90 });
  });

  it('reads the rules, and an admin replaces them from a JSON file', async () => {
    expect(usageCall(['alerts', 'rules'])).toEqual({ role: 'viewer', path: '/api/usage-alerts/rules' });
    const file = join(mkdtempSync(join(tmpdir(), 'alerts-')), 'rules.json');
    writeFileSync(file, '{"rules":[]}');
    const set = usageCall(['alerts', 'rules', 'set', file]);
    expect(set).toMatchObject({ role: 'admin', path: '/ui/api/usage-alerts/rules' });
    expect(await set.body!(async () => undefined)).toEqual({ rules: [] });
  });

  it('refuses a stray word or a bad number, before any call', () => {
    expect(() => usageCall(['alerts', 'more'])).toThrow(/usage: hopper usage alerts/);
    expect(() => usageCall(['alerts', 'ack'])).toThrow(/usage: hopper usage alerts/);
    expect(() => usageCall(['alerts', 'snooze', 'a1'])).toThrow(/usage: hopper usage alerts/);
    expect(() => usageCall(['alerts', 'snooze', 'a1', '--minutes', 'soon'])).toThrow(/usage: hopper usage alerts/);
    expect(() => usageCall(['alerts', 'rules', 'set'])).toThrow(/usage: hopper usage alerts/);
  });
});

describe('hopper usage alerts rules preview (issue #3023, part 5)', () => {
  it('previews the rules of a JSON file, over the days it is given, and saves nothing', async () => {
    const file = join(mkdtempSync(join(tmpdir(), 'alerts-')), 'rules.json');
    writeFileSync(file, '{"rules":[]}');
    const preview = usageCall(['alerts', 'rules', 'preview', file]);
    expect(preview).toMatchObject({ role: 'operator', path: '/ui/api/usage-alerts/preview' });
    expect(await preview.body!(async () => undefined)).toEqual({ rules: [] });
    expect(await usageCall(['alerts', 'rules', 'preview', file, '--days', '7']).body!(async () => undefined)).toEqual({ rules: [], days: 7 });
  });

  it('refuses a preview with no file, a bad number of days, or days on another verb', () => {
    expect(() => usageCall(['alerts', 'rules', 'preview'])).toThrow(/usage: hopper usage alerts/);
    expect(() => usageCall(['alerts', 'rules', 'preview', 'f.json', '--days', 'week'])).toThrow(/usage: hopper usage alerts/);
    expect(() => usageCall(['alerts', 'rules', 'set', 'f.json', '--days', '7'])).toThrow(/usage: hopper usage alerts/);
    expect(() => usageCall(['alerts', '--days', '7'])).toThrow(/usage: hopper usage alerts/);
  });
});
