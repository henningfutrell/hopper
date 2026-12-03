// `hopper usage financials` (issue #3022): the call the operator CLI makes, before any daemon. It reads
// GET /api/usage/financials, as the UI and an agent do, and prints a CSV as it is.
import { describe, expect, it } from 'vitest';
import { usageCall } from '../../src/cli-operator-usage.ts';

describe('hopper usage financials (issue #3022)', () => {
  it('reads the financials, with the range, group and filters it is given', () => {
    expect(usageCall(['financials'])).toEqual({ role: 'viewer', path: '/api/usage/financials' });
    expect(usageCall(['financials', '--range', 'week', '--by', 'model', '--repo', 'octo/shed']))
      .toEqual({ role: 'viewer', path: '/api/usage/financials?range=week&by=model&repo=octo%2Fshed' });
    expect(usageCall(['financials', '--by', 'kind', '--key', 'code'])).toEqual({ role: 'viewer', path: '/api/usage/financials?by=kind&key=code' });
    // Part 5: by a tag key's values, and only one project's work.
    expect(usageCall(['financials', '--by', 'tag', '--tag', 'team', '--project', 'garden']))
      .toEqual({ role: 'viewer', path: '/api/usage/financials?by=tag&tag=team&project=garden' });
  });

  it('takes dates as a custom range, and prints the CSV as it is', () => {
    expect(usageCall(['financials', '--from', '2026-11-01', '--to', '2026-11-30']))
      .toEqual({ role: 'viewer', path: '/api/usage/financials?range=custom&from=2026-11-01&to=2026-11-30' });
    expect(usageCall(['financials', '--csv'])).toEqual({ role: 'viewer', path: '/api/usage/financials?format=csv', raw: true });
  });

  it('refuses an unknown option or a stray word, before any call', () => {
    expect(() => usageCall(['financials', '--person', 'x'])).toThrow(/usage: hopper usage financials/);
    expect(() => usageCall(['financials', 'more'])).toThrow(/usage: hopper usage financials/);
  });
});

describe('hopper usage financials settings (issue #3022 part 4)', () => {
  it('reads the settings, and an admin sets the ones named', async () => {
    expect(usageCall(['financials', 'settings'])).toEqual({ role: 'viewer', path: '/api/financials-settings' });
    const set = usageCall(['financials', 'settings', 'set', '--default-range', 'week', '--forecast', 'trailing_average', '--trailing-days', '14', '--columns', 'tokens,costUsd',
      '--decimals', '0', '--oversized-sizes', 'small,large', '--oversized-max-tokens', '200000', '--cache-drop-share', '0.4', '--cache-min-ratio', '0.1', '--cache-min-tokens', '5000']);
    expect(set).toMatchObject({ role: 'admin', path: '/ui/api/financials-settings' });
    expect(await set.body!(async () => ({}))).toEqual({
      defaultRange: 'week', forecast: 'trailing_average', trailingDays: 14, columns: ['tokens', 'costUsd'], decimals: 0,
      oversized: { sizes: ['small', 'large'], maxTokens: 200000 }, cacheShift: { dropShare: 0.4, minRatio: 0.1, minTokens: 5000 },
    });
    expect(await usageCall(['financials', 'settings', 'set', '--decimals', '3']).body!(async () => ({}))).toEqual({ decimals: 3 });
    // Part 6: the seat thresholds.
    expect(await usageCall(['financials', 'settings', 'set', '--idle-seat-value', '0.25', '--heavy-seat-value', '3']).body!(async () => ({}))).toEqual({ seats: { idleValue: 0.25, heavyValue: 3 } });
    // Part 7: the reasoning shift thresholds.
    expect(await usageCall(['financials', 'settings', 'set', '--reasoning-rise-factor', '3', '--reasoning-min-share', '0.2', '--reasoning-min-tokens', '5000']).body!(async () => ({})))
      .toEqual({ reasoningShift: { riseFactor: 3, minShare: 0.2, minTokens: 5000 } });
    // Part 9: the currency.
    expect(await usageCall(['financials', 'settings', 'set', '--currency', 'EUR', '--currency-rate', '0.92']).body!(async () => ({}))).toEqual({ currency: { code: 'EUR', perUsd: 0.92 } });
    // Part 11: the work units, the whole list; none clears it.
    expect(await usageCall(['financials', 'settings', 'set', '--work-units', 'Merged=pull_request_merged; Reports=job_finished:research+proposal']).body!(async () => ({})))
      .toEqual({ workUnits: [{ name: 'Merged', outcome: 'pull_request_merged', kinds: [] }, { name: 'Reports', outcome: 'job_finished', kinds: ['research', 'proposal'] }] });
    expect(await usageCall(['financials', 'settings', 'set', '--work-units', 'none']).body!(async () => ({}))).toEqual({ workUnits: [] });
  });

  it('refuses a set with nothing to set, or a number that is not one', () => {
    expect(() => usageCall(['financials', 'settings', 'set'])).toThrow(/usage: hopper usage financials settings/);
    expect(() => usageCall(['financials', 'settings', 'set', '--trailing-days', 'many'])).toThrow(/usage: hopper usage financials settings/);
    expect(() => usageCall(['financials', 'settings', 'set', '--work-units', 'Shipped=release'])).toThrow(/"release" is no outcome/);
  });
});
