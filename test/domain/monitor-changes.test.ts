// Issue #3175 part 8: the change predicate as a setting. Each monitor kind names its meaningful changes as keys; a setting
// names the keys that wake a job. A change not named moves the mark and wakes no job, so the same state never wakes it later;
// the end of what the monitor watches (merged, closed, gone) always wakes it. Pure.
import { describe, expect, it } from 'vitest';
import { MONITOR_CHANGES } from '../../src/domain/monitor-changes.ts';
import { branchMonitorOutcome, issueMonitorOutcome, pullRequestMonitorOutcome, type MonitoredBranch, type MonitoredIssue, type MonitoredPullRequest } from '../../src/domain/monitors.ts';
import { deploymentMonitorOutcome, type MonitoredDeployment } from '../../src/domain/deployment-monitors.ts';
import { NO_MONITOR_SETTINGS, effectiveMonitors, monitorSettingsCounts, normalMonitorSettings } from '../../src/domain/monitor-settings.ts';

const T0 = Date.parse('2026-12-03T10:00:00.000Z');
const at = (ms: number) => new Date(ms).toISOString();
const PR_URL = 'https://github.com/octo/tools/pull/8';
const PR: MonitoredPullRequest = { url: PR_URL, state: 'open', draft: false, conflicting: false, checks: 'pending', headCommittedAt: at(T0 - 3600_000), reviews: [] };

describe('the change keys of each monitor kind (issue #3175 part 8)', () => {
  it('names each kind\'s meaningful changes; a Signal has one change only, so it has no keys', () => {
    expect(MONITOR_CHANGES).toEqual({
      pull_request: ['review', 'checks_passed', 'checks_failed', 'commits', 'conflicts', 'draft', 'ready'],
      issue: ['comment', 'labels', 'assigned', 'edited'],
      branch: ['checks_passed', 'checks_failed'],
      deployment: ['started', 'in_progress', 'succeeded', 'failed', 'inactive', 'other'],
    });
  });
});

describe('a pull request monitor with the changes that wake set (issue #3175 part 8)', () => {
  it('moves the mark for a change not named, and wakes the job once for one named', () => {
    const wakeOn = ['review'];
    const one = pullRequestMonitorOutcome(PR, undefined, T0, T0 + 1000, wakeOn);
    const passed = pullRequestMonitorOutcome({ ...PR, checks: 'passing' }, one.mark, T0, T0 + 60_000, wakeOn);
    expect(passed).toMatchObject({ met: false, result: expect.stringContaining('not set to wake on: checks_passed') });
    expect(passed.mark?.fingerprint).not.toBe(one.mark?.fingerprint);
    expect(pullRequestMonitorOutcome({ ...PR, checks: 'passing' }, passed.mark, T0, T0 + 120_000, wakeOn).met).toBe(false);
    const reviewed = { ...PR, checks: 'passing' as const, reviews: [{ state: 'approved', submittedAt: at(T0 + 100_000) }] };
    expect(pullRequestMonitorOutcome(reviewed, passed.mark, T0, T0 + 180_000, wakeOn)).toMatchObject({ met: true, note: `${PR_URL} changed: it was approved` });
  });

  it('tells only the changes named when several came', () => {
    const one = pullRequestMonitorOutcome(PR, undefined, T0, T0 + 1000, ['checks_failed']);
    const two = pullRequestMonitorOutcome({ ...PR, checks: 'failing', conflicting: true }, one.mark, T0, T0 + 60_000, ['checks_failed']);
    expect(two).toMatchObject({ met: true, note: `${PR_URL} changed: its checks failed` });
  });

  it('a review that came after the wait began wakes the first check only when `review` is named', () => {
    const reviewed = { ...PR, reviews: [{ state: 'commented', submittedAt: at(T0 + 500) }] };
    expect(pullRequestMonitorOutcome(reviewed, undefined, T0, T0 + 1000, ['commits']).met).toBe(false);
    expect(pullRequestMonitorOutcome(reviewed, undefined, T0, T0 + 1000, ['review']).met).toBe(true);
  });

  it('wakes the job when the pull request ends, also with no change named', () => {
    const one = pullRequestMonitorOutcome(PR, undefined, T0, T0 + 1000, []);
    expect(pullRequestMonitorOutcome({ ...PR, state: 'merged' }, one.mark, T0, T0 + 60_000, [])).toMatchObject({ met: true, note: `${PR_URL} changed: it was merged` });
  });

  it('with no setting, every change wakes the job, as before', () => {
    const one = pullRequestMonitorOutcome(PR, undefined, T0, T0 + 1000);
    expect(pullRequestMonitorOutcome({ ...PR, draft: true }, one.mark, T0, T0 + 60_000).met).toBe(true);
  });
});

describe('the other kinds with the changes that wake set (issue #3175 part 8)', () => {
  it('an issue: a label moves the mark, a comment wakes, a close always wakes', () => {
    const url = 'https://github.com/octo/tools/issues/12';
    const issue: MonitoredIssue = { url, state: 'open', title: 't', body: 'b', labels: [], assignees: [], comments: [] };
    const one = issueMonitorOutcome(issue, undefined, T0, T0 + 1000, ['comment']);
    const labelled = issueMonitorOutcome({ ...issue, labels: ['bug'] }, one.mark, T0, T0 + 60_000, ['comment']);
    expect(labelled).toMatchObject({ met: false, result: expect.stringContaining('not set to wake on: labels') });
    const comments = [{ id: 5, createdAt: at(T0 + 90_000) }];
    expect(issueMonitorOutcome({ ...issue, labels: ['bug'], comments }, labelled.mark, T0, T0 + 120_000, ['comment'])).toMatchObject({ met: true, note: `${url} changed: it got 1 new comment` });
    expect(issueMonitorOutcome({ ...issue, state: 'closed' }, labelled.mark, T0, T0 + 120_000, []).met).toBe(true);
    expect(issueMonitorOutcome({ ...issue, comments }, undefined, T0, T0 + 120_000, ['labels']).met).toBe(false);
  });

  it('a branch\'s checks: only a failure wakes when only `checks_failed` is named', () => {
    const url = 'https://github.com/octo/tools/commits/main';
    const run = (head: string, state: 'pending' | 'passing' | 'failing'): MonitoredBranch => ({ url, state: 'found', head, checks: [{ name: 'test', state }] });
    const A = 'a'.repeat(40), B = 'b'.repeat(40);
    const one = branchMonitorOutcome(run(A, 'pending'), undefined, T0 + 1000, ['checks_failed']);
    const passed = branchMonitorOutcome(run(A, 'passing'), one.mark, T0 + 60_000, ['checks_failed']);
    expect(passed).toMatchObject({ met: false, result: expect.stringContaining('not set to wake on: checks_passed') });
    expect(branchMonitorOutcome(run(B, 'failing'), passed.mark, T0 + 120_000, ['checks_failed'])).toMatchObject({ met: true, note: expect.stringContaining('its checks failed at bbbbbbb') });
  });

  it('the deployments to an environment: only a failure wakes when only `failed` is named', () => {
    const url = 'https://github.com/octo/tools/deployments/production';
    const dep = (id: number, status?: string): MonitoredDeployment => ({ url, state: 'found', deployment: { id, sha: 'c'.repeat(40), ...(status ? { status } : {}) } });
    const one = deploymentMonitorOutcome(dep(1, 'success'), undefined, T0 + 1000, ['failed']);
    const started = deploymentMonitorOutcome(dep(2, 'in_progress'), one.mark, T0 + 60_000, ['failed']);
    expect(started).toMatchObject({ met: false, result: expect.stringContaining('not set to wake on: started') });
    expect(deploymentMonitorOutcome(dep(2, 'success'), started.mark, T0 + 120_000, ['failed']).met).toBe(false);
    expect(deploymentMonitorOutcome(dep(3, 'failure'), started.mark, T0 + 180_000, ['started']).met).toBe(true);
    const two = deploymentMonitorOutcome(dep(3), one.mark, T0 + 180_000, ['failed']);
    expect(deploymentMonitorOutcome(dep(3, 'error'), two.mark, T0 + 240_000, ['failed'])).toMatchObject({ met: true, note: expect.stringContaining('failed with an error') });
  });
});

describe('the changes that wake, as a setting (issue #3175 part 8)', () => {
  it('when never set, every change of each kind wakes', () => {
    const e = effectiveMonitors(NO_MONITOR_SETTINGS, { repo: 'octo/tools' });
    expect(e.changes.pull_request).toEqual({ wakeOn: MONITOR_CHANGES.pull_request, from: 'default' });
    expect(e.changes.deployment).toEqual({ wakeOn: MONITOR_CHANGES.deployment, from: 'default' });
  });

  it('takes each kind\'s changes from the most specific scope that names them', () => {
    const e = effectiveMonitors({
      ...NO_MONITOR_SETTINGS,
      all: { changes: { pull_request: ['review'] } },
      orgs: { octo: { changes: { issue: ['comment'], pull_request: ['review', 'checks_failed'] } } },
      repos: { 'octo/tools': { changes: { issue: [] } } },
    }, { repo: 'octo/tools' });
    expect(e.changes.pull_request).toEqual({ wakeOn: ['review', 'checks_failed'], from: 'org' });
    expect(e.changes.issue).toEqual({ wakeOn: [], from: 'repo' });
    expect(e.changes.branch.from).toBe('default');
  });

  it('keeps known keys only, once each, in the kind\'s order, and counts the kinds narrowed', () => {
    const s = normalMonitorSettings({ ...NO_MONITOR_SETTINGS, all: { changes: { pull_request: ['ready', 'review', 'review', 'nope'], branch: ['checks_passed', 'checks_failed'] } } });
    expect(s.all).toEqual({ changes: { pull_request: ['review', 'ready'], branch: ['checks_passed', 'checks_failed'] } });
    expect(monitorSettingsCounts(s).narrowed).toEqual(['pull_request']);
  });
});
