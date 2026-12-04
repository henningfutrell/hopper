// Issue #3175 part 2: a wake-on-change monitor on an issue (a ticket). A check makes a fingerprint of the issue's state, its
// labels, its assignees, its comments and its text; the same fingerprint never wakes the job, a meaningful change wakes it
// once, and another change only moves the mark. Pure.
import { describe, expect, it } from 'vitest';
import { issueChanges, issueFingerprintOf, issueMonitorOutcome, observeIssue, type IssueObserved, type MonitoredIssue } from '../../src/domain/monitors.ts';
import { conditionKey, conditionOf, newCheck } from '../../src/domain/wait-checks.ts';
import type { Job } from '../../src/domain/types.ts';

const T0 = Date.parse('2026-12-03T10:00:00.000Z');
const URL = 'https://github.com/octo/tools/issues/12';
const at = (ms: number) => new Date(ms).toISOString();
const OPEN: MonitoredIssue = { url: URL, state: 'open', title: 'A bug', body: 'It breaks.', labels: ['bug'], assignees: [], comments: [{ id: 1, createdAt: at(T0 - 3600_000) }] };

function twice(first: MonitoredIssue, then: MonitoredIssue) {
  const one = issueMonitorOutcome(first, undefined, T0, T0 + 1000);
  return { one, two: issueMonitorOutcome(then, one.mark, T0, T0 + 60_000) };
}

describe('the fingerprint of an issue (issue #3175 part 2)', () => {
  it('is the same for the same state, whatever the order of labels and assignees, and differs when a field differs', () => {
    const o = observeIssue(OPEN)!;
    expect(issueFingerprintOf(o)).toMatch(/^[0-9a-f]{16}$/);
    expect(issueFingerprintOf(observeIssue({ ...OPEN, labels: ['b', 'a'] })!)).toBe(issueFingerprintOf(observeIssue({ ...OPEN, labels: ['a', 'b'] })!));
    for (const change of [{ state: 'closed' }, { labels: [] }, { assignees: ['x'] }, { comments: 2 }, { lastComment: 9 }, { text: 'other' }] as Partial<IssueObserved>[]) {
      expect(issueFingerprintOf({ ...o, ...change })).not.toBe(issueFingerprintOf(o));
    }
  });

  it('keeps no title or body, only a hash of them', () => {
    const o = observeIssue(OPEN)!;
    expect(JSON.stringify(o)).not.toContain('It breaks');
    expect(o.text).toMatch(/^[0-9a-f]{16}$/);
  });

  it('is not made while its comments cannot be read', () => {
    expect(observeIssue({ ...OPEN, comments: undefined })).toBeUndefined();
    expect(observeIssue({ url: URL, state: 'closed', title: 'A bug', body: '' })).toMatchObject({ state: 'closed', comments: 0 });
  });
});

describe('an issue monitor (issue #3175 part 2)', () => {
  it('the first check keeps a mark and does not wake the job', () => {
    expect(issueMonitorOutcome(OPEN, undefined, T0, T0 + 1000)).toMatchObject({ met: false, mark: { observedAt: at(T0 + 1000), observed: { state: 'open', comments: 1 } } });
  });

  it('the same fingerprint: not met, and no new mark', () => {
    const { two } = twice(OPEN, { ...OPEN, labels: ['bug'] });
    expect(two).toMatchObject({ met: false, result: expect.stringContaining('did not change') });
    expect(two.mark).toBeUndefined();
  });

  it.each<[string, Partial<MonitoredIssue>, string]>([
    ['a new comment', { comments: [...OPEN.comments!, { id: 2, createdAt: at(T0 + 30_000) }] }, 'it got 1 new comment'],
    ['a label added', { labels: ['bug', 'blocked'] }, 'its labels changed: +blocked'],
    ['a label removed', { labels: [] }, 'its labels changed: -bug'],
    ['assigned', { assignees: ['someone'] }, 'it was assigned'],
    ['its text edited', { body: 'It breaks on start.' }, 'its title or body was edited'],
    ['closed', { state: 'closed', stateReason: 'completed' }, 'it was closed (completed)'],
  ])('a meaningful change wakes it: %s', (_name, change, says) => {
    const { two } = twice(OPEN, { ...OPEN, ...change });
    expect(two).toMatchObject({ met: true, note: `${URL} changed: ${says}` });
  });

  it('a change that is not meaningful moves the mark and does not wake it: a comment deleted, an assignee removed', () => {
    const assigned = { ...OPEN, assignees: ['someone'] };
    const { one, two } = twice(assigned, { ...assigned, assignees: [], comments: [] });
    expect(two.met).toBe(false);
    expect(two.mark?.fingerprint).not.toBe(one.mark?.fingerprint);
    expect(issueChanges(observeIssue(assigned)!, observeIssue({ ...assigned, assignees: [] })!)).toEqual([]);
  });

  it('a comment after the wait began counts at the first check; one before it does not', () => {
    expect(issueMonitorOutcome(OPEN, undefined, T0, T0 + 1000).met).toBe(false);
    const after = { ...OPEN, comments: [...OPEN.comments!, { id: 2, createdAt: at(T0 + 500) }] };
    expect(issueMonitorOutcome(after, undefined, T0, T0 + 1000)).toMatchObject({ met: true, note: `${URL} changed: it got 1 new comment` });
  });

  it('an issue that is gone ends the wait; one it cannot read is broken, not met', () => {
    expect(issueMonitorOutcome({ url: URL, state: 'not_found' }, undefined, T0, T0)).toMatchObject({ met: true, note: expect.stringContaining('is no issue') });
    expect(issueMonitorOutcome({ ...OPEN, comments: undefined }, undefined, T0, T0)).toEqual({ met: false, result: `the hopper cannot read the comments of ${URL}`, broken: true });
  });
});

describe('a wait on an issue\'s change (issue #3175 part 2)', () => {
  const waiting = (w: Partial<NonNullable<Job['wait']>> = {}): Job => ({
    id: 'j1', status: 'waiting_on', source: { source: 's', kind: 'github', key: 'k', repo: 'octo/tools', number: 7 },
    wait: { for: 'any change of issue 12', since: at(T0), on: { kind: 'item', number: 12, about: 'change' }, ...w },
  } as unknown as Job);

  it('its condition is issue_changed, keyed by the issue; an item wait with no change is as before', () => {
    expect(conditionOf(waiting())).toEqual({ kind: 'issue_changed', repo: 'octo/tools', number: 12 });
    expect(conditionKey({ kind: 'issue_changed', repo: 'Octo/Tools', number: 12 })).toBe('issue_changed:octo/tools#12');
    expect(conditionOf(waiting({ on: { kind: 'item', number: 12 } })).kind).toBe('items_ended');
  });

  it('is first checked at once, to take its mark, and a check-in does not make it a recheck', () => {
    const check = newCheck(waiting({ checkLine: 'in 20m' }), T0 + 5000);
    expect(check.condition.kind).toBe('issue_changed');
    expect(check.nextCheckAt).toBe(at(T0));
  });
});
