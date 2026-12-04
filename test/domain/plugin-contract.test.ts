// The plugin contract version (issue #3231, design.md "One plugin model"): which contract a plugin may declare, and how it runs.
import { describe, expect, it } from 'vitest';
import { compatibilityOf, contractProblem, OLDEST_PLUGIN_CONTRACT, PLUGIN_CONTRACT } from '../../src/domain/plugins.ts';

describe('contractProblem', () => {
  it('takes no contract, or a whole number from the oldest to the current one', () => {
    expect(contractProblem(undefined)).toBeUndefined();
    for (let c = OLDEST_PLUGIN_CONTRACT; c <= PLUGIN_CONTRACT; c++) expect(contractProblem(c)).toBeUndefined();
  });

  it('refuses a newer, an older or a broken contract, and says what to do', () => {
    expect(contractProblem(PLUGIN_CONTRACT + 1)).toMatch(new RegExp(`contract ${PLUGIN_CONTRACT + 1} is newer than this hopper's \\(${PLUGIN_CONTRACT}\\)`));
    expect(contractProblem(OLDEST_PLUGIN_CONTRACT - 1)).toMatch(/older than the oldest this hopper runs/);
    expect(contractProblem(1.5)).toMatch(/whole number/);
    expect(contractProblem('1')).toMatch(/whole number/);
  });
});

describe('compatibilityOf', () => {
  it('the current contract runs as it is; no contract runs in compatibility mode, as the oldest', () => {
    expect(compatibilityOf(PLUGIN_CONTRACT)).toEqual({ status: 'current' });
    expect(compatibilityOf(undefined)).toEqual({ status: 'compatibility', reason: `declares no contract version: run as contract ${OLDEST_PLUGIN_CONTRACT}` });
  });
});
