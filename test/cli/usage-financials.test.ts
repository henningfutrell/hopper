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
