// `hopper usage attribution` and `hopper usage tokens --by project|user|tag --tag <key>` (issue #3021 part 2): the call the
// operator CLI makes, before any daemon.
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { usageCall } from '../../src/cli-operator-usage.ts';

const none = async () => undefined;

describe('hopper usage attribution (issue #3021)', () => {
  it('reads the projects, and an admin saves the fields a JSON file names', async () => {
    expect(usageCall(['attribution'])).toEqual({ role: 'viewer', path: '/api/usage/attribution' });
    const file = join(mkdtempSync(join(tmpdir(), 'usage-attribution-')), 'projects.json');
    writeFileSync(file, JSON.stringify({ projects: [{ name: 'storefront', repos: ['acme/*'] }] }));
    const set = usageCall(['attribution', 'set', '--file', file]);
    expect(set).toMatchObject({ role: 'admin', path: '/ui/api/usage/attribution' });
    expect(await set.body!(none)).toEqual({ projects: [{ name: 'storefront', repos: ['acme/*'] }] });
  });

  it('groups the ledger by a tag', () => {
    expect(usageCall(['tokens', '--by', 'tag', '--tag', 'team'])).toEqual({ role: 'viewer', path: '/api/usage/tokens?by=tag&tag=team' });
    expect(usageCall(['tokens', '--by', 'day', '--split', 'project'])).toEqual({ role: 'viewer', path: '/api/usage/tokens?by=day&split=project' });
  });

  it('refuses a call it does not know', () => {
    expect(() => usageCall(['attribution', 'set'])).toThrow();
    expect(() => usageCall(['attribution', 'drop'])).toThrow();
    expect(() => usageCall(['tokens', '--job', 'j1', '--tag', 'team'])).toThrow();
  });
});

describe('hopper usage value (issue #3021 part 4)', () => {
  it('reads the value metrics of the last months', () => {
    expect(usageCall(['value'])).toEqual({ role: 'viewer', path: '/api/usage/value' });
    expect(usageCall(['value', '--months', '6'])).toEqual({ role: 'viewer', path: '/api/usage/value?months=6' });
    expect(() => usageCall(['value', 'set'])).toThrow();
    expect(() => usageCall(['value', '--months', 'x'])).toThrow();
  });
});

describe('hopper usage reconcile (issue #3021 part 6)', () => {
  it('reads the reconciliation of the last days', () => {
    expect(usageCall(['reconcile'])).toEqual({ role: 'viewer', path: '/api/usage/reconciliation' });
    expect(usageCall(['reconcile', '--days', '7'])).toEqual({ role: 'viewer', path: '/api/usage/reconciliation?days=7' });
    expect(() => usageCall(['reconcile', 'now'])).toThrow();
    expect(() => usageCall(['reconcile', '--days', 'x'])).toThrow();
  });
});
