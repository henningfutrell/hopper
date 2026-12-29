// The work units in the Financials view and in Settings (issue #3022 part 11): a unit's line and its hover, and the text a
// person edits, read back as units or refused with why. Pure.
import { describe, expect, it } from 'vitest';
import { DEFAULT_FINANCIALS_SETTINGS } from '../../src/domain/financials-settings.ts';
import { financialsSettingsDraft, financialsSettingsPatch } from '../../ui/src/model/financials-settings.ts';
import { unitsFromText, unitsToText, workUnitLine, workUnitTitle } from '../../ui/src/model/financials-units.ts';
import type { WorkUnitTokens } from '../../ui/src/model/wire.ts';

const S = DEFAULT_FINANCIALS_SETTINGS;
const MERGED: WorkUnitTokens = {
  name: 'Merged', outcome: 'pull_request_merged', kinds: [], count: 4, tokens: 40_000,
  spread: { count: 4, mean: 10_000, median: 8000, worstDecile: 20_000 },
};

describe('the work units (issue #3022 part 11)', () => {
  it('says a unit in a line, and its inputs on hover, in tokens', () => {
    expect(workUnitLine(MERGED)).toBe('Merged: median 8.0k tokens per unit · worst decile 20k tokens · 4 done, 40k tokens in all');
    expect(workUnitLine({ ...MERGED, count: 0, tokens: 0, spread: undefined } as WorkUnitTokens)).toBe('Merged: none done in this range');
    expect(workUnitTitle(MERGED)).toBe('A pull request merged, by jobs of any kind of work. 4 done: mean 10k tokens, median 8.0k tokens, worst decile 20k tokens (the 90th percentile). Each counts every token of the jobs that did it, at any time.');
    expect(workUnitTitle({ ...MERGED, name: 'Reports', outcome: 'job_finished', kinds: ['research', 'proposal'] })).toMatch(/^A job finished, by jobs of the kinds research or proposal\./);
  });

  it('reads the text a person edits: one unit a line, the same form as the CLI', () => {
    const units = [{ name: 'Merged', outcome: 'pull_request_merged' as const, kinds: [] }, { name: 'Reports', outcome: 'job_finished' as const, kinds: ['research' as const] }];
    expect(unitsToText(units)).toBe('Merged=pull_request_merged\nReports=job_finished:research');
    expect(unitsFromText(unitsToText(units))).toEqual({ ok: true, units });
    expect(unitsFromText('  \n')).toEqual({ ok: true, units: [] });
    expect(unitsFromText('Shipped=release')).toEqual({ ok: false, error: expect.stringContaining('release') });
    expect(unitsFromText('A=job_finished\na=issue_closed')).toEqual({ ok: false, error: expect.stringContaining('twice') });
  });

  it('saves the work units in the settings form: only when they differ', () => {
    const d = financialsSettingsDraft(S);
    expect(d.workUnits).toBe('');
    expect(financialsSettingsPatch(S, d)).toEqual({ ok: true, patch: undefined });
    expect(financialsSettingsPatch(S, { ...d, workUnits: 'Closed=issue_closed' })).toEqual({ ok: true, patch: { workUnits: [{ name: 'Closed', outcome: 'issue_closed', kinds: [] }] } });
    expect(financialsSettingsPatch(S, { ...d, workUnits: 'Closed=closing' })).toEqual({ ok: false, error: expect.stringMatching(/^Work units: /) });
    const set = { ...S, workUnits: [{ name: 'Closed', outcome: 'issue_closed' as const, kinds: [] }] };
    expect(financialsSettingsPatch(set, financialsSettingsDraft(set))).toEqual({ ok: true, patch: undefined });
    expect(financialsSettingsPatch(set, { ...financialsSettingsDraft(set), workUnits: '' })).toEqual({ ok: true, patch: { workUnits: [] } });
  });
});
