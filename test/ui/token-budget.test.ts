// Issue #2302, part 3: the token budget in Settings, an admin's. What is on, in one sentence, and the change a save
// sends: only what differs, or why the draft is refused. Every cap is in tokens (issue #3499). Pure.
import { describe, expect, it } from 'vitest';
import { TOKEN_BUDGET_CAPS, tokenBudgetPatch, tokenBudgetSummary } from '../../ui/src/model/token-ledger.ts';

const OFF = { jobTokens: 0, dayTokens: 0, repoDayTokens: 0, monthTokens: 0, repoMonthTokens: 0, projectMonthTokens: 0 };
const DRAFT = { jobTokens: '0', dayTokens: '0', repoDayTokens: '0', monthTokens: '0', repoMonthTokens: '0', projectMonthTokens: '0' };

describe('the token budget in Settings (issue #2302)', () => {
  it('says what is on', () => {
    expect(tokenBudgetSummary(OFF)).toBe('Off: no job is paused or held for what it spends.');
    expect(tokenBudgetSummary({ ...OFF, jobTokens: 5_000_000 })).toBe('A job is paused when it used 5.0M tokens.');
  });

  it('sends only what changed, and refuses what is not a whole number from 0', () => {
    const s = OFF;
    expect(tokenBudgetPatch(s, { ...DRAFT, jobTokens: '0' })).toEqual({ ok: true, patch: undefined });
    expect(tokenBudgetPatch(s, { ...DRAFT, jobTokens: '5000000' })).toEqual({ ok: true, patch: { jobTokens: 5_000_000 } });
    expect(tokenBudgetPatch(s, { ...DRAFT, jobTokens: '' })).toEqual({ ok: true, patch: undefined });
    expect(tokenBudgetPatch(s, { ...DRAFT, jobTokens: '1.5' })).toEqual({ ok: false, error: 'Tokens: a whole number from 0' });
    expect(tokenBudgetPatch(s, { ...DRAFT, jobTokens: '-1' })).toEqual({ ok: false, error: 'Tokens: a whole number from 0' });
  });

  it('has a token cap only: no cost cap (issue #3499)', () => {
    expect([...TOKEN_BUDGET_CAPS]).toEqual(['jobTokens', 'dayTokens', 'repoDayTokens', 'monthTokens', 'repoMonthTokens', 'projectMonthTokens']);
  });

  it('says what the day caps hold (part 5)', () => {
    expect(tokenBudgetSummary({ ...OFF, dayTokens: 9_000_000 })).toBe('No job starts or goes on once the jobs used 9.0M tokens in a day (UTC).');
    expect(tokenBudgetSummary({ ...OFF, jobTokens: 5_000_000, repoDayTokens: 3_000_000 })).toBe('A job is paused when it used 5.0M tokens. No job of a repository starts or goes on once its jobs used 3.0M tokens in a day (UTC).');
  });

  it('sends the day caps that changed, and refuses a bad one', () => {
    expect(tokenBudgetPatch(OFF, { ...DRAFT, dayTokens: '9000000', repoDayTokens: '15' })).toEqual({ ok: true, patch: { dayTokens: 9_000_000, repoDayTokens: 15 } });
    expect(tokenBudgetPatch(OFF, { ...DRAFT, repoDayTokens: '2.5' })).toEqual({ ok: false, error: 'Tokens: a whole number from 0' });
    expect(tokenBudgetPatch(OFF, { ...DRAFT, dayTokens: 'x' })).toEqual({ ok: false, error: 'Tokens: a whole number from 0' });
  });

  it('says what the month caps hold, and sends the ones that changed (issue #3022 part 3)', () => {
    expect(tokenBudgetSummary({ ...OFF, monthTokens: 300_000_000 })).toBe('No job starts or goes on once the jobs used 300.0M tokens in a month (UTC).');
    expect(tokenBudgetSummary({ ...OFF, repoMonthTokens: 50_000_000 })).toBe('No job of a repository starts or goes on once its jobs used 50.0M tokens in a month (UTC).');
    expect(tokenBudgetPatch(OFF, { ...DRAFT, monthTokens: '300', repoMonthTokens: '50000000' })).toEqual({ ok: true, patch: { monthTokens: 300, repoMonthTokens: 50_000_000 } });
    expect(tokenBudgetPatch(OFF, { ...DRAFT, monthTokens: '1.5' })).toEqual({ ok: false, error: 'Tokens: a whole number from 0' });
  });

  it('says what the month caps per project hold, and sends the ones that changed (issue #3022 part 10)', () => {
    expect(tokenBudgetSummary({ ...OFF, projectMonthTokens: 120_000 })).toBe('No job of a project starts or goes on once its jobs used 120k tokens in a month (UTC).');
    expect(tokenBudgetPatch(OFF, { ...DRAFT, projectMonthTokens: '20000000' })).toEqual({ ok: true, patch: { projectMonthTokens: 20_000_000 } });
    expect(tokenBudgetPatch(OFF, { ...DRAFT, projectMonthTokens: 'x' })).toEqual({ ok: false, error: 'Tokens: a whole number from 0' });
  });
});
