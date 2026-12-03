// `hopper usage alerts policy` (issue #3023 part 26): the call the operator CLI makes for the org layer of the usage alert
// rules, before any daemon. It reads GET /api/usage-alerts/policy, saves the org rules from a JSON file, and grants or
// removes an alert override, as Settings does.
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { usageCall } from '../../src/cli-operator-usage.ts';

const fileOf = (text: string): string => {
  const file = join(mkdtempSync(join(tmpdir(), 'alert-policy-')), 'policy.json');
  writeFileSync(file, text);
  return file;
};

const org = { rules: [], actions: ['notify', 'park'], overrides: [] };
const reads: string[] = [];
const get = async (path: string): Promise<unknown> => { reads.push(path); return { org, effective: [] }; };

describe('hopper usage alerts policy (issue #3023 part 26)', () => {
  it('reads the policy layers, or only the org record or the rules that apply', () => {
    expect(usageCall(['alerts', 'policy'])).toEqual({ role: 'viewer', path: '/api/usage-alerts/policy' });
    const shown = usageCall(['alerts', 'policy', 'show', 'org']);
    expect(shown).toMatchObject({ role: 'viewer', path: '/api/usage-alerts/policy' });
    expect(shown.pick!({ org, effective: [1] })).toEqual(org);
    expect(usageCall(['alerts', 'policy', 'show', 'effective']).pick!({ org, effective: [1] })).toEqual([1]);
  });

  it('saves the org rules and actions from a JSON file', async () => {
    const set = usageCall(['alerts', 'policy', 'set', fileOf('{"rules":[],"actions":["notify"]}')]);
    expect(set).toMatchObject({ role: 'admin', path: '/ui/api/usage-alerts/policy' });
    expect(await set.body!(get)).toEqual({ rules: [], actions: ['notify'] });
  });

  it('keeps the org actions as they are when the file gives only the rules', async () => {
    reads.length = 0;
    expect(await usageCall(['alerts', 'policy', 'set', fileOf('[]')]).body!(get)).toEqual({ rules: [], actions: ['notify', 'park'] });
    expect(await usageCall(['alerts', 'policy', 'set', fileOf('{"rules":[]}')]).body!(get)).toEqual({ rules: [], actions: ['notify', 'park'] });
    expect(reads).toEqual(['/api/usage-alerts/policy', '/api/usage-alerts/policy']);
  });

  it('grants an override of one org rule for one user, and removes one', async () => {
    const grant = usageCall(['alerts', 'policy', 'override', 'grant', 'trial', '--rule', 'org-budget', '--user', 'u2', '--reason', 'a trial week', '--expires', '2099-01-01T00:00:00Z']);
    expect(grant).toMatchObject({ role: 'admin', path: '/ui/api/usage-alerts/policy/overrides' });
    expect(await grant.body!(get)).toEqual({ name: 'trial', rule: 'org-budget', user: 'u2', reason: 'a trial week', expires: '2099-01-01T00:00:00Z' });
    const remove = usageCall(['alerts', 'policy', 'override', 'remove', 'trial']);
    expect(remove).toMatchObject({ role: 'admin', path: '/ui/api/usage-alerts/policy/overrides/remove' });
    expect(await remove.body!(get)).toEqual({ name: 'trial' });
  });

  it('refuses a stray word, a missing flag or a bad file, before any call', async () => {
    expect(() => usageCall(['alerts', 'policy', 'more'])).toThrow(/usage: hopper usage alerts policy/);
    expect(() => usageCall(['alerts', 'policy', 'show', 'user'])).toThrow(/usage: hopper usage alerts policy/);
    expect(() => usageCall(['alerts', 'policy', 'set'])).toThrow(/usage: hopper usage alerts policy/);
    expect(() => usageCall(['alerts', 'policy', 'override', 'grant', 'trial', '--rule', 'org-budget', '--user', 'u2', '--reason', 'r'])).toThrow(/usage: hopper usage alerts policy/);
    expect(() => usageCall(['alerts', 'policy', 'override', 'remove'])).toThrow(/usage: hopper usage alerts policy/);
    expect(() => usageCall(['alerts', 'policy', 'override', 'remove', 'trial', '--user', 'u2'])).toThrow(/usage: hopper usage alerts policy/);
    await expect(usageCall(['alerts', 'policy', 'set', fileOf('not json')]).body!(get)).rejects.toThrow(/not JSON/);
    await expect(usageCall(['alerts', 'policy', 'set', fileOf('"rules"')]).body!(get)).rejects.toThrow(/a JSON list of rules/);
  });
});
