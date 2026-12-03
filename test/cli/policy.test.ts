// `hopper policy` (issue #3020 part 2, src/cli-operator-policy.ts): each verb is the API call it makes, before any daemon,
// and a bad line is the usage. The daemon checks the rules and answers 400 for a bad one.
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { policyCall } from '../../src/cli-operator-policy.ts';

const none = async () => undefined;
const file = (content: string): string => {
  const p = join(mkdtempSync(join(tmpdir(), 'policy-')), 'rules.json');
  writeFileSync(p, content);
  return p;
};
const RULES = [{ name: 'base', layer: 'org', on: true, match: {}, guard: { frontier: false } }];

describe('hopper policy (issue #3020 part 2)', () => {
  it('reads both records, one record, and a dry run with the work it names', () => {
    expect(policyCall([])).toEqual({ role: 'viewer', path: '/api/routing-policy' });
    expect(policyCall(['show'])).toEqual({ role: 'viewer', path: '/api/routing-policy' });
    const org = policyCall(['show', 'org']);
    expect(org).toMatchObject({ role: 'viewer', path: '/api/routing-policy' });
    expect(org.pick!({ org: { version: 2 }, user: { version: 1 } })).toEqual({ version: 2 });
    expect(policyCall(['dry-run'])).toEqual({ role: 'viewer', path: '/api/routing-policy/dry-run' });
    expect(policyCall(['dry-run', '--repo', 'octo/shed', '--labels', 'docs,hopper:effort-high', '--kind', 'research', '--executor', 'claude', '--model', 'opus', '--title', 'Fix it']))
      .toEqual({ role: 'viewer', path: '/api/routing-policy/dry-run?repo=octo%2Fshed&labels=docs%2Chopper%3Aeffort-high&title=Fix+it&kind=research&executor=claude&model=opus' });
    expect(policyCall(['dry-run', '--routing-policy', '{"guard":{"frontier":false}}']))
      .toEqual({ role: 'viewer', path: '/api/routing-policy/dry-run?routingPolicy=%7B%22guard%22%3A%7B%22frontier%22%3Afalse%7D%7D' });
  });

  it('saves the org or the user rules from a file: a list, or an object with rules', async () => {
    const org = policyCall(['org', 'set', '--file', file(JSON.stringify(RULES))]);
    expect(org).toMatchObject({ role: 'admin', path: '/ui/api/routing-policy/org' });
    expect(await org.body!(none)).toEqual({ rules: RULES });
    const user = policyCall(['user', 'set', '--file', file(JSON.stringify({ rules: [] }))]);
    expect(user).toMatchObject({ role: 'admin', path: '/ui/api/routing-policy/user' });
    expect(await user.body!(none)).toEqual({ rules: [] });
    await expect(policyCall(['org', 'set', '--file', file('[')]).body!(none)).rejects.toThrow(/not JSON/);
    await expect(policyCall(['org', 'set', '--file', '/no/such/file.json']).body!(none)).rejects.toThrow(/--file/);
  });

  it('rolls a record back to a version', async () => {
    const back = policyCall(['org', 'rollback', '3']);
    expect(back).toMatchObject({ role: 'admin', path: '/ui/api/routing-policy/org/rollback' });
    expect(await back.body!(none)).toEqual({ version: 3 });
    expect(await policyCall(['user', 'rollback', '1']).body!(none)).toEqual({ version: 1 });
  });

  it('grants an override for a user or a repository, and removes one', async () => {
    const grant = policyCall(['override', 'grant', 'opus-for-docs', '--repo', 'octo/docs', '--reason', 'release week', '--expires', '2026-12-09T00:00:00Z', '--widen', '{"frontier":true}']);
    expect(grant).toMatchObject({ role: 'admin', path: '/ui/api/routing-policy/overrides' });
    expect(await grant.body!(none)).toEqual({ name: 'opus-for-docs', repo: 'octo/docs', reason: 'release week', expires: '2026-12-09T00:00:00Z', widen: { frontier: true } });
    const forUser = policyCall(['override', 'grant', 'ada', '--user', 'u1', '--reason', 'trial', '--expires', '2026-12-09T00:00:00Z', '--widen', '{}']);
    expect(await forUser.body!(none)).toMatchObject({ name: 'ada', user: 'u1' });
    await expect(policyCall(['override', 'grant', 'x', '--user', 'u1', '--reason', 'r', '--expires', '2026-12-09T00:00:00Z', '--widen', '{']).body!(none)).rejects.toThrow(/--widen: not JSON/);
    const remove = policyCall(['override', 'remove', 'ada']);
    expect(remove).toMatchObject({ role: 'admin', path: '/ui/api/routing-policy/overrides/remove' });
    expect(await remove.body!(none)).toEqual({ name: 'ada' });
  });

  it.each([
    [['frob']], [['show', 'team']], [['org', 'set']], [['org', 'rollback']], [['org', 'rollback', 'two']], [['user', 'drop']],
    [['override', 'grant', 'x', '--reason', 'r', '--expires', 'e', '--widen', '{}']],
    [['override', 'grant', 'x', '--user', 'u', '--repo', 'r', '--reason', 'r', '--expires', 'e', '--widen', '{}']],
    [['override', 'grant', 'x', '--user', 'u', '--expires', 'e', '--widen', '{}']], [['override', 'remove']], [['dry-run', 'more']], [['dry-run', '--person', 'x']],
  ])('%j is the usage', (args) => {
    expect(() => policyCall(args)).toThrow(/^usage: hopper policy/);
  });
});
