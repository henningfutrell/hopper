// Issue #3293: the advisor role's checks. An advisor is a persona (a title, a focus, a summary, its references and its
// profile) and a review that answers findings in a fixed shape: the problem, why it confuses, an alternative, and a new framing
// when the concept itself is wrong. The hopper checks both against bounds, so a plugin cannot fill Intake. An advisor finding on a UI
// state is a UI finding of the `advisor` check, and its Signal asks for the design concept before any code. The references
// stay in the hopper: an issue names no person.
import { describe, expect, it } from 'vitest';
import { advisorPersonaProblem, advisorReviewProblem, reviews, type Advisor, type AdvisorPersona } from '../../src/domain/plugin-advisors.ts';
import { advisorFindingsOf, uiFindingSignalOf } from '../../src/domain/ui-audit-findings.ts';

const persona: AdvisorPersona = {
  title: 'Product designer', focus: 'design', summary: 'Reviews each page as a product designer.',
  references: [{ name: 'A designer', url: 'https://example.test/designer', note: 'composable primitives' }],
  profile: ['compact lists', 'no yellow'],
};
const finding = { rule: 'compact-lists', problem: 'The page shows 80 links at once.', why: 'A person must scan the whole list to find one item.', alternative: 'Show a compact list with a filter.' };

describe('an advisor\'s persona', () => {
  it('is kept when it is within bounds', () => {
    expect(advisorPersonaProblem(persona)).toBeUndefined();
  });

  it('is refused when it is no persona, its focus is unknown, or a field is out of bounds', () => {
    expect(advisorPersonaProblem(undefined)).toMatch(/no advisor persona/);
    expect(advisorPersonaProblem({ ...persona, focus: 'taste' })).toMatch(/focus/);
    expect(advisorPersonaProblem({ ...persona, title: '' })).toMatch(/title/);
    expect(advisorPersonaProblem({ ...persona, profile: Array.from({ length: 51 }, () => 'x') })).toMatch(/profile/);
    expect(advisorPersonaProblem({ ...persona, references: [{ name: 'x', url: 'not a url' }] })).toMatch(/url/);
  });
});

describe('an advisor\'s review', () => {
  it('is kept when each finding says the problem, why and an alternative', () => {
    expect(advisorReviewProblem({ findings: [] })).toBeUndefined();
    expect(advisorReviewProblem({ findings: [finding, { ...finding, rule: 'wrong-concept', reframe: 'Ask what a person comes here to do.' }] })).toBeUndefined();
  });

  it('is refused when a finding lacks a part, its rule is no short name, or it has too many', () => {
    expect(advisorReviewProblem(null)).toMatch(/no advisor review/);
    expect(advisorReviewProblem({ findings: [{ ...finding, why: '' }] })).toMatch(/why/);
    expect(advisorReviewProblem({ findings: [{ ...finding, rule: 'Has Spaces' }] })).toMatch(/rule/);
    expect(advisorReviewProblem({ findings: Array.from({ length: 21 }, () => finding) })).toMatch(/findings/);
    expect(advisorReviewProblem({ findings: [{ ...finding, problem: 'x'.repeat(301) }] })).toMatch(/problem/);
  });

  it('an advisor reviews UI states unless it names other subjects', () => {
    const a: Advisor = { name: 'd', persona, review: async () => ({ findings: [] }) };
    expect(reviews(a, 'ui-state')).toBe(true);
    expect(reviews({ ...a, subjects: [] }, 'ui-state')).toBe(false);
  });
});

describe('advisor findings on a UI state as UI findings', () => {
  const state = { id: '/jobs', route: '/jobs', via: { from: '/', action: { verb: 'follow' as const, selector: 'a#jobs' } } };
  const answers = [{ advisor: 'designer', persona, findings: [finding, { ...finding, rule: 'wrong-concept', problem: 'The page lists 17 jobs as a table.', reframe: 'Ask what a person comes here to do.' }] }];

  it('is one finding of the advisor check per advisor, rule and problem, with a key stable across counts', () => {
    const fs = advisorFindingsOf('app', state, answers);
    expect(fs).toHaveLength(2);
    expect(fs[0]).toMatchObject({ check: 'advisor', target: 'app', stateId: '/jobs', route: '/jobs', path: 'follow a#jobs from /', advisor: { name: 'designer', rule: 'compact-lists' } });
    expect(fs[0]!.key).toMatch(/^ui-audit:app:advisor:\/jobs:[0-9a-f]{16}$/);
    const again = advisorFindingsOf('app', state, [{ ...answers[0]!, findings: [{ ...finding, problem: 'The page shows 95 links at once.' }] }]);
    expect(again[0]!.key).toBe(fs[0]!.key);
    expect(advisorFindingsOf('app', state, [{ ...answers[0]!, advisor: 'other' }])[0]!.key).not.toBe(fs[0]!.key);
  });

  it('its Signal shows the problem, explains it, offers the alternative and a new framing, and asks for the concept first', () => {
    const [, second] = advisorFindingsOf('app', state, answers);
    const s = uiFindingSignalOf(second!, 'https://app.example.test');
    expect(s).toMatchObject({ sourceType: 'ui-audit', trust: 'pending', summary: 'UI audit: advisor designer on /jobs', payload: { labels: ['ui-audit', 'ui-audit:advisor'] } });
    const lines = s.payload.text!.split('\n');
    expect(lines).toEqual(expect.arrayContaining([
      'Check: advisor', 'Route: /jobs', 'Advisor: designer (Product designer, design)', 'Rule: wrong-concept',
      'Problem: The page lists 17 jobs as a table.', 'Why it confuses: A person must scan the whole list to find one item.',
      'Alternative: Show a compact list with a filter.', 'New framing: Ask what a person comes here to do.',
      'Profile: compact lists; no yellow',
    ]));
    expect(lines.find((l) => l.startsWith('Concept first:'))).toMatch(/a person accepts/);
    // The references stay in the hopper: an issue names no person.
    expect(s.payload.text).not.toContain('A designer');
    expect(s.payload.text).not.toContain('example.test/designer');
  });
});
