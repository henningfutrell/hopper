// Issue #3175 part 3: a wake-on-change monitor on a pipeline, the checks of a branch's tip. A check makes a fingerprint of
// the tip commit, the combined state of its checks and the names of the checks that failed; the same fingerprint never wakes
// the job, the checks of a tip that end (passed or failed) wake it once, and a new tip whose checks still run only moves the
// mark. Pure.
import { describe, expect, it } from 'vitest';
import { observePipeline, pipelineChanges, pipelineFingerprintOf, pipelineMonitorOutcome, type MonitoredPipeline } from '../../src/domain/monitors.ts';
import { conditionKey, conditionOf, newCheck } from '../../src/domain/wait-checks.ts';
import { waitOnLabel, waitOnOf } from '../../src/domain/wait-on.ts';
import type { Job } from '../../src/domain/types.ts';

const T0 = Date.parse('2026-12-03T10:00:00.000Z');
const URL = 'https://github.com/octo/tools/commits/main';
const at = (ms: number) => new Date(ms).toISOString();
const A = 'a'.repeat(40), B = 'b'.repeat(40);
const RUNNING: MonitoredPipeline = { url: URL, state: 'found', head: A, checks: [{ name: 'test', state: 'pending' }, { name: 'lint', state: 'passing' }] };
const pass = (head = A): MonitoredPipeline => ({ url: URL, state: 'found', head, checks: [{ name: 'test', state: 'passing' }, { name: 'lint', state: 'passing' }] });
const fail = (head = A): MonitoredPipeline => ({ url: URL, state: 'found', head, checks: [{ name: 'test', state: 'failing' }, { name: 'lint', state: 'passing' }] });

function twice(first: MonitoredPipeline, then: MonitoredPipeline) {
  const one = pipelineMonitorOutcome(first, undefined, T0 + 1000);
  return { one, two: pipelineMonitorOutcome(then, one.mark, T0 + 60_000) };
}

describe('the fingerprint of a pipeline (issue #3175 part 3)', () => {
  it('is its tip, the combined state of its checks and the checks that failed, in a fixed order', () => {
    expect(observePipeline(RUNNING)).toEqual({ head: A, checks: 'pending', failing: [] });
    expect(observePipeline(fail())).toEqual({ head: A, checks: 'failing', failing: ['test'] });
    expect(observePipeline({ url: URL, state: 'found', head: A, checks: [] })).toEqual({ head: A, checks: 'none', failing: [] });
    const o = observePipeline(RUNNING)!;
    expect(pipelineFingerprintOf(o)).toMatch(/^[0-9a-f]{16}$/);
    expect(pipelineFingerprintOf(observePipeline({ ...RUNNING, checks: [...RUNNING.checks!].reverse() })!)).toBe(pipelineFingerprintOf(o));
    for (const change of [{ head: B }, { checks: 'passing' as const }, { failing: ['x'] }]) expect(pipelineFingerprintOf({ ...o, ...change })).not.toBe(pipelineFingerprintOf(o));
  });

  it('a check whose state the hopper cannot tell counts as running', () => {
    expect(observePipeline({ ...RUNNING, checks: [{ name: 'test', state: 'unknown' }] })).toMatchObject({ checks: 'pending' });
  });

  it('is not made with no tip or no checks read', () => {
    expect(observePipeline({ url: URL, state: 'found', checks: [] })).toBeUndefined();
    expect(observePipeline({ url: URL, state: 'found', head: A })).toBeUndefined();
  });
});

describe('a pipeline monitor (issue #3175 part 3)', () => {
  it('the first check keeps a mark and does not wake the job, even when the checks ended', () => {
    expect(pipelineMonitorOutcome(RUNNING, undefined, T0 + 1000)).toMatchObject({ met: false, mark: { observedAt: at(T0 + 1000), observed: { head: A, checks: 'pending' } } });
    expect(pipelineMonitorOutcome(pass(), undefined, T0 + 1000).met).toBe(false);
  });

  it('the same fingerprint: not met, and no new mark', () => {
    const { two } = twice(RUNNING, { ...RUNNING });
    expect(two).toMatchObject({ met: false, result: expect.stringContaining('did not change') });
    expect(two.mark).toBeUndefined();
  });

  it.each<[string, MonitoredPipeline, MonitoredPipeline, string]>([
    ['its checks passed', RUNNING, pass(), 'its checks passed at aaaaaaa'],
    ['its checks failed', RUNNING, fail(), 'its checks failed at aaaaaaa: test'],
    ['a new tip whose checks passed', fail(), pass(B), 'its checks passed at bbbbbbb'],
    ['a new tip whose checks failed too', fail(), fail(B), 'its checks failed at bbbbbbb: test'],
    ['one more check failed', fail(), { ...fail(), checks: [{ name: 'test', state: 'failing' }, { name: 'lint', state: 'failing' }] }, 'its checks failed at aaaaaaa: lint, test'],
  ])('a meaningful change wakes it: %s', (_name, first, then, says) => {
    expect(twice(first, then).two).toMatchObject({ met: true, note: `${URL} changed: ${says}` });
  });

  it('a change that is not meaningful moves the mark and does not wake it: a new tip whose checks run or have not started', () => {
    for (const then of [{ ...RUNNING, head: B }, { url: URL, state: 'found' as const, head: B, checks: [] }]) {
      const { one, two } = twice(pass(), then);
      expect(two.met).toBe(false);
      expect(two.mark?.fingerprint).not.toBe(one.mark?.fingerprint);
    }
    expect(pipelineChanges(observePipeline(fail())!, observePipeline({ ...fail(), checks: [{ name: 'test', state: 'pending' }] })!)).toEqual([]);
  });

  it('a branch that is gone ends the wait; a pipeline it cannot read is broken, not met', () => {
    expect(pipelineMonitorOutcome({ url: URL, state: 'not_found' }, undefined, T0)).toMatchObject({ met: true, note: expect.stringContaining('names no branch') });
    expect(pipelineMonitorOutcome({ url: URL, state: 'found', head: A }, undefined, T0)).toEqual({ met: false, result: `the hopper cannot read the checks of ${URL}`, broken: true });
  });
});

describe('a wait on a pipeline (issue #3175 part 3)', () => {
  it.each([
    ['pipeline main', { kind: 'pipeline', branch: 'main' }],
    ['pipeline main change', { kind: 'pipeline', branch: 'main' }],
    ['pipeline release/2.1 any change', { kind: 'pipeline', branch: 'release/2.1' }],
    ['pipeline o/r@dev', { kind: 'pipeline', repo: 'o/r', branch: 'dev' }],
  ])('on: "%s"', (on, want) => {
    expect(waitOnOf({ for: 'the deploy pipeline', on })).toEqual(want);
  });

  it('reads as a few words', () => {
    expect(waitOnLabel({ kind: 'pipeline', branch: 'main' })).toBe('the pipeline of branch main to change');
    expect(waitOnLabel({ kind: 'pipeline', repo: 'o/r', branch: 'dev' })).toBe('the pipeline of o/r@dev to change');
  });

  const waiting = (w: Partial<NonNullable<Job['wait']>> = {}): Job => ({
    id: 'j1', status: 'waiting_on', source: { source: 's', kind: 'github', key: 'k', repo: 'octo/tools', number: 7 },
    wait: { for: 'the pipeline of main', since: at(T0), on: { kind: 'pipeline', branch: 'main' }, ...w },
  } as unknown as Job);

  it('its condition is pipeline_changed, keyed by the repository and the branch, first checked at once', () => {
    expect(conditionOf(waiting())).toEqual({ kind: 'pipeline_changed', repo: 'octo/tools', branch: 'main' });
    expect(conditionOf(waiting({ on: { kind: 'pipeline', repo: 'o/r', branch: 'dev' } }))).toEqual({ kind: 'pipeline_changed', repo: 'o/r', branch: 'dev' });
    expect(conditionKey({ kind: 'pipeline_changed', repo: 'Octo/Tools', branch: 'main' })).toBe('pipeline_changed:octo/tools@main');
    const check = newCheck(waiting({ checkLine: 'in 20m' }), T0 + 5000);
    expect(check.condition.kind).toBe('pipeline_changed');
    expect(check.nextCheckAt).toBe(at(T0));
  });
});
