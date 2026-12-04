// The triage view on Intake's request cards (issue #3176 part 21), pure: the answer of GET /api/triage it takes, the
// request cards of a source, the cards with no triage of their text as it is now, and the rank as a person reads it.
import { describe, expect, it } from 'vitest';
import type { IntakeOutcome } from '../../src/domain/intake.ts';
import type { TriageEntry } from '../../src/domain/triage.ts';
import { isTriageView, rankText, requestCardsOf, untriaged } from '../../ui/src/model/triage.ts';

const card = (n: number, hash = String(n).repeat(64).slice(0, 64)): IntakeOutcome => ({
  key: `https://github.com/octo/tools/issues/${n}`, title: `Request ${n}`, reason: 'a request: approve it to take it', action: 'approve', group: 'request',
  request: { hash, title: `Request ${n}`, body: 'Please change it.', author: 'stranger', actors: [], why: [] },
} as IntakeOutcome);
const entry = (n: number, more: Partial<TriageEntry> = {}): TriageEntry => ({
  source: 'github-account', key: `https://github.com/octo/tools/issues/${n}`, hash: String(n).repeat(64).slice(0, 64), title: `Request ${n}`,
  at: '2026-12-04T10:00:00.000Z', summary: 'Asks for a change.', flags: [], rank: 'medium', reason: 'A defect with a workaround.', ...more,
});

describe('the triage view on request cards', () => {
  it('takes only the answer of GET /api/triage: a fake answers {} for a route it does not know', () => {
    expect(isTriageView({ entries: [], queued: 0 })).toBe(true);
    expect(isTriageView({ entries: [entry(1)], queued: 2 })).toBe(true);
    expect(isTriageView({})).toBe(false);
    expect(isTriageView(null)).toBe(false);
    expect(isTriageView({ entries: 'no', queued: 0 })).toBe(false);
  });

  it('lists the request cards of a source: an issue that waits for approval with its request, and nothing else', () => {
    const other = { key: 'https://github.com/octo/tools/issues/3', title: 'Nobody has it', reason: 'not assigned to you', action: 'assign', group: 'not-assigned' } as IntakeOutcome;
    const approved = { ...card(4), action: undefined } as IntakeOutcome;
    expect(requestCardsOf([card(1), other, approved, card(2)])).toEqual([
      { key: card(1).key, hash: card(1).request!.hash }, { key: card(2).key, hash: card(2).request!.hash },
    ]);
  });

  it('counts a card as not triaged when it has no triage of its text as it is now, or its step failed', () => {
    const cards = requestCardsOf([card(1), card(2), card(3), card(4, 'f'.repeat(64))]);
    const entries = [entry(1), entry(2, { summary: undefined, rank: undefined, reason: undefined, error: 'the step timed out' }), entry(4)];
    expect(untriaged(cards, entries)).toEqual([card(2).key, card(3).key, card(4).key]);
    expect(untriaged(cards.slice(0, 1), entries)).toEqual([]);
  });

  it('says each rank in plain words, and a failed step as failed', () => {
    expect(rankText(entry(1, { rank: 'critical' }))).toBe('Critical');
    expect(rankText(entry(1, { rank: 'low' }))).toBe('Low');
    expect(rankText(entry(1, { rank: undefined, error: 'no answer' }))).toBe('Failed');
  });
});
