// `hopper usage pricing` (issue #3021): the call the operator CLI makes, before any daemon.
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { usageCall } from '../../src/cli-operator-usage.ts';

const none = async () => undefined;

describe('hopper usage pricing (issue #3021)', () => {
  it('reads the price book, and an admin saves the fields a JSON file names, with --reprice when asked', async () => {
    expect(usageCall(['pricing'])).toEqual({ role: 'viewer', path: '/api/usage/pricing' });
    const file = join(mkdtempSync(join(tmpdir(), 'usage-pricing-')), 'pricing.json');
    writeFileSync(file, JSON.stringify({ accounts: [{ account: 'a@example.com', mode: 'api-key' }] }));
    const set = usageCall(['pricing', 'set', '--file', file]);
    expect(set).toMatchObject({ role: 'admin', path: '/ui/api/usage/pricing' });
    expect(await set.body!(none)).toEqual({ accounts: [{ account: 'a@example.com', mode: 'api-key' }] });
    expect(await usageCall(['pricing', 'set', '--file', file, '--reprice']).body!(none)).toEqual({ accounts: [{ account: 'a@example.com', mode: 'api-key' }], reprice: true });
  });

  it('refuses a call it does not know', () => {
    expect(() => usageCall(['pricing', 'set'])).toThrow();
    expect(() => usageCall(['pricing', 'drop'])).toThrow();
    expect(() => usageCall(['pricing', '--reprice'])).toThrow();
  });
});
