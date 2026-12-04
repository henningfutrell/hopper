// Issue #3175 part 4: a wake-on-change monitor on the deployments to an environment (GitHub's deployments). A check makes a
// fingerprint of the newest deployment to the environment, its commit and the state of its newest status; the same
// fingerprint never wakes the job, a new deployment or a deployment that moves on (in progress, succeeded, failed) wakes it
// once, and a deployment that waits in the queue only moves the mark. Pure.
import { describe, expect, it } from 'vitest';
import { deploymentChanges, deploymentFingerprintOf, deploymentMonitorOutcome, observeDeployment, type MonitoredDeployment } from '../../src/domain/deployment-monitors.ts';
import { conditionKey, conditionOf, isMonitor, newCheck } from '../../src/domain/wait-checks.ts';
import { waitOnLabel, waitOnOf } from '../../src/domain/wait-on.ts';
import type { Job } from '../../src/domain/types.ts';

const T0 = Date.parse('2026-12-03T10:00:00.000Z');
const URL = 'https://github.com/octo/tools/deployments/production';
const at = (ms: number) => new Date(ms).toISOString();
const A = 'a'.repeat(40), B = 'b'.repeat(40);
const dep = (status?: string, id = 11, sha = A): MonitoredDeployment => ({ url: URL, state: 'found', deployment: { id, sha, ...(status ? { status } : {}) } });
const NONE: MonitoredDeployment = { url: URL, state: 'found' };

function twice(first: MonitoredDeployment, then: MonitoredDeployment) {
  const one = deploymentMonitorOutcome(first, undefined, T0 + 1000);
  return { one, two: deploymentMonitorOutcome(then, one.mark, T0 + 60_000) };
}

describe('the fingerprint of the deployments to an environment (issue #3175 part 4)', () => {
  it('is the newest deployment, its commit and the state of its newest status, in a fixed order', () => {
    expect(observeDeployment(dep('in_progress'))).toEqual({ deployment: 11, sha: A, status: 'in_progress' });
    expect(observeDeployment(dep())).toEqual({ deployment: 11, sha: A, status: 'none' });
    expect(observeDeployment(NONE)).toEqual({ deployment: 0, sha: '', status: 'none' });
    const o = observeDeployment(dep('queued'))!;
    expect(deploymentFingerprintOf(o)).toMatch(/^[0-9a-f]{16}$/);
    expect(deploymentFingerprintOf(observeDeployment(dep('queued'))!)).toBe(deploymentFingerprintOf(o));
    for (const change of [{ deployment: 12 }, { sha: B }, { status: 'success' }]) expect(deploymentFingerprintOf({ ...o, ...change })).not.toBe(deploymentFingerprintOf(o));
  });

  it('is not made of a repository that is gone', () => {
    expect(observeDeployment({ url: URL, state: 'not_found' })).toBeUndefined();
  });
});

describe('a deployment monitor (issue #3175 part 4)', () => {
  it('the first check keeps a mark and does not wake the job, even when the deployment ended', () => {
    expect(deploymentMonitorOutcome(dep('queued'), undefined, T0 + 1000)).toMatchObject({ met: false, mark: { observedAt: at(T0 + 1000), observed: { deployment: 11, status: 'queued' } } });
    expect(deploymentMonitorOutcome(dep('success'), undefined, T0 + 1000).met).toBe(false);
  });

  it('the same fingerprint: not met, and no new mark', () => {
    const { two } = twice(dep('in_progress'), dep('in_progress'));
    expect(two).toMatchObject({ met: false, result: expect.stringContaining('did not change') });
    expect(two.mark).toBeUndefined();
  });

  it.each<[string, MonitoredDeployment, MonitoredDeployment, string]>([
    ['it started', dep('queued'), dep('in_progress'), 'the deployment of aaaaaaa is in progress'],
    ['it succeeded', dep('in_progress'), dep('success'), 'the deployment of aaaaaaa succeeded'],
    ['it failed', dep('in_progress'), dep('failure'), 'the deployment of aaaaaaa failed'],
    ['it ended in an error', dep('in_progress'), dep('error'), 'the deployment of aaaaaaa failed with an error'],
    ['it was made inactive', dep('success'), dep('inactive'), 'the deployment of aaaaaaa is inactive'],
    ['a new deployment', dep('success'), dep(undefined, 12, B), 'a new deployment of bbbbbbb started'],
    ['a new deployment that is in progress', dep('success'), dep('in_progress', 12, B), 'a new deployment of bbbbbbb started; it is in progress'],
    ['the first deployment', NONE, dep('queued'), 'a new deployment of aaaaaaa started'],
  ])('a meaningful change wakes it: %s', (_name, first, then, says) => {
    expect(twice(first, then).two).toMatchObject({ met: true, note: `${URL} changed: ${says}` });
  });

  it('a change that is not meaningful moves the mark and does not wake it: a deployment that waits in the queue', () => {
    const { one, two } = twice(dep(), dep('queued'));
    expect(two.met).toBe(false);
    expect(two.mark?.fingerprint).not.toBe(one.mark?.fingerprint);
    expect(deploymentChanges(observeDeployment(dep('queued'))!, observeDeployment(dep('pending'))!)).toEqual([]);
  });

  it('a repository that is gone ends the wait', () => {
    expect(deploymentMonitorOutcome({ url: URL, state: 'not_found' }, undefined, T0)).toMatchObject({ met: true, note: expect.stringContaining('names no repository') });
  });
});

describe('a wait on the deployments to an environment (issue #3175 part 4)', () => {
  it.each([
    ['deployment production', { kind: 'deployment', environment: 'production' }],
    ['deployment production change', { kind: 'deployment', environment: 'production' }],
    ['deployment staging/eu any change', { kind: 'deployment', environment: 'staging/eu' }],
    ['deployment o/r@prod', { kind: 'deployment', repo: 'o/r', environment: 'prod' }],
  ])('on: "%s"', (on, want) => {
    expect(waitOnOf({ for: 'the release to reach production', on })).toEqual(want);
  });

  it('reads as a few words', () => {
    expect(waitOnLabel({ kind: 'deployment', environment: 'production' })).toBe('the deployments to environment production to change');
    expect(waitOnLabel({ kind: 'deployment', repo: 'o/r', environment: 'prod' })).toBe('the deployments of o/r to prod to change');
  });

  const waiting = (w: Partial<NonNullable<Job['wait']>> = {}): Job => ({
    id: 'j1', status: 'waiting_on', source: { source: 's', kind: 'github', key: 'k', repo: 'octo/tools', number: 7 },
    wait: { for: 'the release', since: at(T0), on: { kind: 'deployment', environment: 'production' }, ...w },
  } as unknown as Job);

  it('its condition is deployment_changed, keyed by the repository and the environment, first checked at once', () => {
    expect(conditionOf(waiting())).toEqual({ kind: 'deployment_changed', repo: 'octo/tools', environment: 'production' });
    expect(conditionOf(waiting({ on: { kind: 'deployment', repo: 'o/r', environment: 'prod' } }))).toEqual({ kind: 'deployment_changed', repo: 'o/r', environment: 'prod' });
    expect(conditionKey({ kind: 'deployment_changed', repo: 'Octo/Tools', environment: 'production' })).toBe('deployment_changed:octo/tools@production');
    expect(isMonitor({ kind: 'deployment_changed', repo: 'o/r', environment: 'prod' })).toBe(true);
    const check = newCheck(waiting({ checkLine: 'in 20m' }), T0 + 5000);
    expect(check.condition.kind).toBe('deployment_changed');
    expect(check.nextCheckAt).toBe(at(T0));
  });
});
