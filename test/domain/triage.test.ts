// Read-only triage (issue #3176 part 3): which cards a person may triage, how a triage is kept, and the ranked view. Pure.
import { describe, expect, it } from 'vitest';
import type { IntakeOutcome } from '../../src/domain/intake.ts';
import type { SourceStatus } from '../../src/domain/sources.ts';
import { TRIAGE_KEPT, cardsToTriage, keepTriage, requestCards, triaged, triageView, type TriageEntry } from '../../src/domain/triage.ts';

const request = (key: string, hash: string, title = 'Fix it'): IntakeOutcome => ({
  key, title, repo: 'octo/tools', reason: 'a request', action: 'approve', group: 'request',
  request: { hash, title, body: 'Please fix it.', author: 'stranger', actors: [], why: ['written by stranger'] },
});
const status = (name: string, intake: IntakeOutcome[]): SourceStatus => ({ name, kind: 'github-account', state: 'ok', itemsSeen: 0, jobsCreated: 0, activeJobs: 0, detail: { intake } });
const A = 'https://github.com/octo/tools/issues/1', B = 'https://github.com/octo/tools/issues/2', TAKEN = 'https://github.com/octo/tools/issues/3';
const statuses = [status('github', [request(A, 'ha'), request(B, 'hb'), { key: TAKEN, title: 'Mine', repo: 'octo/tools' }]), status('alerts', [request('signal-1', 'hs', 'CPU high')])];
const entry = (over: Partial<TriageEntry>): TriageEntry => ({ source: 'github', key: A, hash: 'ha', title: 'Fix it', at: '2026-12-03T12:00:00.000Z', summary: 's', flags: [], rank: 'low', reason: 'r', ...over });

describe('the cards triage reads', () => {
  it('are the request cards the sources list now, with their text', () => {
    expect(requestCards(statuses).map((c) => [c.source, c.key, c.hash])).toEqual([['github', A, 'ha'], ['github', B, 'hb'], ['alerts', 'signal-1', 'hs']]);
    expect(requestCards(statuses, 'github')[0]).toEqual({ source: 'github', key: A, hash: 'ha', title: 'Fix it', repo: 'octo/tools', text: 'title: Fix it\n\nPlease fix it.' });
  });

  it('a person names: a key that is no request card of the source is skipped, with why', () => {
    const r = cardsToTriage(statuses, 'github', [B, TAKEN, 'signal-1']);
    expect(r.cards.map((c) => c.key)).toEqual([B]);
    expect(Object.keys(r.skipped)).toEqual([TAKEN, 'signal-1']);
    expect(cardsToTriage(statuses, 'github').cards.map((c) => c.key)).toEqual([A, B]);
  });
});

describe('the kept triages', () => {
  it('keep one per card, the newest first, at most TRIAGE_KEPT', () => {
    const kept = keepTriage([entry({ key: B }), entry({ rank: 'high' })], entry({ rank: 'critical' }));
    expect(kept.map((e) => [e.key, e.rank])).toEqual([[A, 'critical'], [B, 'low']]);
    let many: TriageEntry[] = [];
    for (let i = 0; i < TRIAGE_KEPT + 5; i++) many = keepTriage(many, entry({ key: `k${i}` }));
    expect(many).toHaveLength(TRIAGE_KEPT);
    expect(many[0]!.key).toBe(`k${TRIAGE_KEPT + 4}`);
  });

  it('a card is triaged only for its text as it is now, and not when the step failed', () => {
    const [card] = requestCards(statuses, 'github');
    expect(triaged([entry({})], card!)).toBe(true);
    expect(triaged([entry({ hash: 'old' })], card!)).toBe(false);
    expect(triaged([entry({ error: 'claude not found' })], card!)).toBe(false);
  });
});

describe('the view', () => {
  it('ranks the most urgent first and a failed step last, the newest first within a rank; an old text or a card gone is left out', () => {
    const cards = requestCards(statuses);
    const kept = [
      entry({ key: A, rank: 'low' }),
      entry({ key: B, hash: 'hb', rank: 'critical' }),
      entry({ source: 'alerts', key: 'signal-1', hash: 'hs', rank: undefined, error: 'timeout' }),
      entry({ source: 'github', key: 'gone', rank: 'critical' }),
      entry({ source: 'alerts', key: 'signal-1', hash: 'old', rank: 'critical' }),
    ];
    expect(triageView(kept, cards).map((e) => e.key)).toEqual([B, A, 'signal-1']);
    const tie = [entry({ key: A, at: '2026-12-03T10:00:00.000Z' }), entry({ key: B, hash: 'hb', at: '2026-12-03T11:00:00.000Z' })];
    expect(triageView(tie, cards).map((e) => e.key)).toEqual([B, A]);
  });
});
