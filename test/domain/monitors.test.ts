// Issue #3175: wake-on-change monitors. A check makes a fingerprint of what it observed; the same fingerprint never wakes
// the job, a meaningful change wakes it once, and another change only moves the mark. Pure.
import { describe, expect, it } from 'vitest';
import { fingerprintOf, meaningfulChanges, observePullRequest, pullRequestMonitorOutcome, type MonitoredPullRequest, type PullRequestObserved } from '../../src/domain/monitors.ts';
import { conditionKey, conditionOf, newCheck } from '../../src/domain/wait-checks.ts';
import type { Job } from '../../src/domain/types.ts';

const T0 = Date.parse('2026-12-03T10:00:00.000Z');
const URL = 'https://github.com/octo/tools/pull/8';
const OPEN: MonitoredPullRequest = { url: URL, state: 'open', draft: false, conflicting: false, checks: 'pending', headCommittedAt: '2026-12-03T09:00:00.000Z', reviews: [] };
const at = (ms: number) => new Date(ms).toISOString();

/** The outcome of a first check, then of a second one against the mark the first kept. */
function twice(first: MonitoredPullRequest, then: MonitoredPullRequest) {
  const one = pullRequestMonitorOutcome(first, undefined, T0, T0 + 1000);
  return { one, two: pullRequestMonitorOutcome(then, one.mark, T0, T0 + 60_000) };
}

describe('the fingerprint (issue #3175)', () => {
  it('is the same for the same state, and differs when a field differs', () => {
    const o = observePullRequest(OPEN)!;
    expect(fingerprintOf(o)).toBe(fingerprintOf({ ...o }));
    expect(fingerprintOf(o)).toMatch(/^[0-9a-f]{16}$/);
    for (const change of [{ checks: 'passing' }, { reviews: 1 }, { head: 'x' }, { draft: true }, { conflicting: true }, { state: 'merged' }] as Partial<PullRequestObserved>[]) {
      expect(fingerprintOf({ ...o, ...change })).not.toBe(fingerprintOf(o));
    }
  });

  it('is not made when the checks or the reviews cannot be read', () => {
    expect(observePullRequest({ ...OPEN, checks: 'unknown' })).toBeUndefined();
    expect(observePullRequest({ ...OPEN, reviews: undefined })).toBeUndefined();
    expect(observePullRequest({ ...OPEN, checks: undefined })).toMatchObject({ checks: 'none' });
  });
});

describe('a pull request monitor (issue #3175)', () => {
  it('the first check keeps a mark and does not wake the job', () => {
    const one = pullRequestMonitorOutcome(OPEN, undefined, T0, T0 + 1000);
    expect(one).toMatchObject({ met: false, mark: { observedAt: at(T0 + 1000), observed: { checks: 'pending', reviews: 0 } } });
  });

  it('the same fingerprint: not met, and no new mark', () => {
    const { two } = twice(OPEN, { ...OPEN });
    expect(two.met).toBe(false);
    expect(two.mark).toBeUndefined();
    expect(two).toMatchObject({ result: expect.stringContaining('did not change') });
  });

  it.each<[string, Partial<MonitoredPullRequest>, string]>([
    ['checks passed', { checks: 'passing' }, 'its checks passed'],
    ['checks failed', { checks: 'failing' }, 'its checks failed'],
    ['a new review', { reviews: [{ state: 'approved', submittedAt: at(T0 + 30_000) }] }, 'it was approved'],
    ['new commits', { headCommittedAt: at(T0 + 30_000) }, 'it got new commits'],
    ['merge conflicts', { conflicting: true }, 'it has merge conflicts'],
    ['made a draft', { draft: true }, 'it was made a draft'],
    ['merged', { state: 'merged' }, 'it was merged'],
  ])('a meaningful change wakes it: %s', (_name, change, says) => {
    const { two } = twice(OPEN, { ...OPEN, ...change });
    expect(two).toMatchObject({ met: true, note: `${URL} changed: ${says}` });
    expect(two.mark?.fingerprint).toBe(fingerprintOf(observePullRequest({ ...OPEN, ...change, reviews: change.reviews ?? [] })!));
  });

  it('a change that is not meaningful moves the mark and does not wake it', () => {
    const passing = { ...OPEN, checks: 'passing' as const };
    const { one, two } = twice(passing, { ...passing, checks: 'pending' });
    expect(two.met).toBe(false);
    expect(two.mark?.fingerprint).not.toBe(one.mark?.fingerprint);
    expect(meaningfulChanges({ ...observePullRequest(OPEN)!, conflicting: true }, observePullRequest(OPEN)!)).toEqual([]);
  });

  it('a review after the wait began counts at the first check; one before it does not', () => {
    const before = { ...OPEN, reviews: [{ state: 'changes_requested', submittedAt: at(T0 - 3600_000) }] };
    expect(pullRequestMonitorOutcome(before, undefined, T0, T0 + 1000).met).toBe(false);
    const after = { ...OPEN, reviews: [{ state: 'commented', submittedAt: at(T0 + 500) }] };
    expect(pullRequestMonitorOutcome(after, undefined, T0, T0 + 1000)).toMatchObject({ met: true, note: `${URL} changed: it got a review with comments` });
  });

  it('a pull request that is gone, or ended, ends the wait; one it cannot read is broken, not met', () => {
    expect(pullRequestMonitorOutcome({ url: URL, state: 'not_found' }, undefined, T0, T0)).toMatchObject({ met: true });
    expect(pullRequestMonitorOutcome({ url: URL, state: 'closed' }, undefined, T0, T0)).toMatchObject({ met: true, note: `${URL} changed: it was closed` });
    expect(pullRequestMonitorOutcome({ ...OPEN, checks: 'unknown' }, undefined, T0, T0)).toEqual({ met: false, result: `the hopper cannot read the checks of ${URL}`, broken: true });
  });
});

describe('a wait on a pull request\'s change (issue #3175)', () => {
  const waiting = (w: Partial<NonNullable<Job['wait']>> = {}): Job => ({
    id: 'j1', status: 'waiting_on', source: { source: 's', kind: 'github', key: 'k', repo: 'octo/tools', number: 7 },
    wait: { for: 'any change of PR 8', since: at(T0), on: { kind: 'pull_request', number: 8, about: 'change' }, ...w },
  } as unknown as Job);

  it('its condition is pr_changed, keyed by the pull request', () => {
    expect(conditionOf(waiting())).toEqual({ kind: 'pr_changed', repo: 'octo/tools', number: 8 });
    expect(conditionKey({ kind: 'pr_changed', repo: 'Octo/Tools', number: 8 })).toBe('pr_changed:octo/tools#8');
  });

  it('is first checked at once, to take its mark, and a check-in does not make it a recheck', () => {
    const check = newCheck(waiting({ checkLine: 'in 20m' }), T0 + 5000);
    expect(check.condition.kind).toBe('pr_changed');
    expect(check.nextCheckAt).toBe(at(T0));
    expect(check.wakeAt).toBeUndefined();
  });
});
