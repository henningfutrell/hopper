// The work units an admin names (issue #3022 part 11): a stored list read as valid units, their text form, and the cost
// of each unit done in a range, with its spread. Pure.
import { describe, expect, it } from 'vitest';
import { parseWorkUnits, workUnitCosts, workUnitsOf, workUnitsText, type OutcomeDone, type WorkOutcome } from '../../src/domain/financials-units.ts';
import { DEFAULT_FINANCIALS_SETTINGS, financialsSettingsOf, financialsSettingsPatch } from '../../src/domain/financials-settings.ts';
import { estimatedCostUsd, type TokenLedgerEntry } from '../../src/domain/token-usage.ts';

const row = (jobId: string, input: number): TokenLedgerEntry => ({
  jobId, session: `s-${jobId}`, model: 'claude-opus-5-5', readAt: '2026-12-02T10:00:00.000Z', last: '2026-12-02T10:00:00.000Z', turns: 1, input, output: 0, cacheRead: 0, cacheWrite: 0,
});
const usd = (input: number): number => estimatedCostUsd('claude-opus-5-5', { input, output: 0, cacheRead: 0, cacheWrite: 0 })!;
const LEDGER: Record<string, TokenLedgerEntry[]> = { a: [row('a', 1000)], b: [row('b', 3000)], c: [row('c', 5000)], d: [row('d', 7000)] };
const KINDS: Record<string, string> = { a: 'code', b: 'code', c: 'research', d: 'tend' };

describe('the work units (issue #3022 part 11)', () => {
  it('reads a stored list: drops a unit not valid, a second unit of the same name, and more than ten', () => {
    expect(DEFAULT_FINANCIALS_SETTINGS.workUnits).toEqual([]);
    expect(workUnitsOf(undefined)).toEqual([]);
    expect(workUnitsOf([
      { name: 'Issues closed', outcome: 'issue_closed', kinds: [] },
      { name: 'Research done', outcome: 'job_finished', kinds: ['research', 'nope'] },
      { name: 'issues closed', outcome: 'pull_request_merged', kinds: [] },
      { name: '', outcome: 'job_finished', kinds: [] },
      { name: 'Bad', outcome: 'release_shipped', kinds: [] },
      { name: 'No=sign', outcome: 'job_finished', kinds: [] },
    ])).toEqual([
      { name: 'Issues closed', outcome: 'issue_closed', kinds: [] },
      { name: 'Research done', outcome: 'job_finished', kinds: ['research'] },
    ]);
    const many = Array.from({ length: 12 }, (_, i) => ({ name: `Unit ${i}`, outcome: 'job_finished', kinds: [] }));
    expect(workUnitsOf(many)).toHaveLength(10);
    expect(financialsSettingsOf({ workUnits: [{ name: ' Merged ', outcome: 'pull_request_merged', kinds: [] }] } as never).workUnits).toEqual([{ name: 'Merged', outcome: 'pull_request_merged', kinds: [] }]);
    // A change replaces the whole list.
    const one = financialsSettingsPatch(DEFAULT_FINANCIALS_SETTINGS, { workUnits: [{ name: 'Merged', outcome: 'pull_request_merged', kinds: [] }] });
    expect(financialsSettingsPatch(one, { decimals: 3 }).workUnits).toEqual(one.workUnits);
    expect(financialsSettingsPatch(one, { workUnits: [] }).workUnits).toEqual([]);
  });

  it('writes and reads the text form, and says why a text is refused', () => {
    const units = [{ name: 'Issues closed', outcome: 'issue_closed' as const, kinds: [] }, { name: 'Reports', outcome: 'job_finished' as const, kinds: ['research' as const, 'proposal' as const] }];
    expect(workUnitsText(units)).toBe('Issues closed=issue_closed; Reports=job_finished:research+proposal');
    expect(parseWorkUnits(workUnitsText(units))).toEqual({ ok: true, units });
    expect(parseWorkUnits('none')).toEqual({ ok: true, units: [] });
    expect(parseWorkUnits('')).toEqual({ ok: true, units: [] });
    expect(parseWorkUnits('Shipped=release')).toEqual({ ok: false, error: expect.stringContaining('release') });
    expect(parseWorkUnits('Shipped=job_finished:chores')).toEqual({ ok: false, error: expect.stringContaining('chores') });
    expect(parseWorkUnits('just a name')).toEqual({ ok: false, error: expect.stringContaining('just a name') });
    expect(parseWorkUnits('A=job_finished; a=issue_closed')).toEqual({ ok: false, error: expect.stringContaining('twice') });
  });

  it('costs each unit done: every ledger row of the jobs that did it, spread over the units, with the kinds it names', () => {
    const done: Record<WorkOutcome, OutcomeDone[]> = {
      pull_request_merged: [{ id: 'octo/shed#1', jobIds: ['a', 'b'] }, { id: 'octo/shed#2', jobIds: ['c'] }],
      job_finished: [{ id: 'a', jobIds: ['a'] }, { id: 'c', jobIds: ['c'] }, { id: 'd', jobIds: ['d'] }],
      issue_closed: [],
    };
    const units = [
      { name: 'Merged', outcome: 'pull_request_merged' as const, kinds: [] },
      { name: 'Code merged', outcome: 'pull_request_merged' as const, kinds: ['code' as const] },
      { name: 'Reports', outcome: 'job_finished' as const, kinds: ['research' as const] },
      { name: 'Issues closed', outcome: 'issue_closed' as const, kinds: [] },
    ];
    const [merged, code, reports, closed] = workUnitCosts(units, done, (id) => LEDGER[id] ?? [], (id) => KINDS[id]);
    expect(merged).toMatchObject({ name: 'Merged', count: 2, tokens: 9000, costUsd: usd(1000) + usd(3000) + usd(5000) });
    expect(merged!.spread).toMatchObject({ count: 2, medianUsd: (usd(4000) + usd(5000)) / 2, worstDecileUsd: usd(5000) });
    expect(merged!.spread!.meanUsd).toBeCloseTo((usd(4000) + usd(5000)) / 2);
    // A unit with a kind counts an outcome one of whose jobs is of it; its cost is still all of their work.
    expect(code).toMatchObject({ count: 1, tokens: 4000, spread: { count: 1, medianUsd: usd(4000) } });
    expect(reports).toMatchObject({ count: 1, tokens: 5000, costUsd: usd(5000) });
    // A unit none was done of is listed, with no spread.
    expect(closed).toEqual({ name: 'Issues closed', outcome: 'issue_closed', kinds: [], count: 0, costUsd: 0, tokens: 0, costKnown: true });
  });
});
