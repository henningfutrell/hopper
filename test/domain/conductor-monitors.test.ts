// Issue #3177 part 5: a conductor wakes on wake-on-change monitors (issue #3175). It names the objects it watches — a pull
// request, an issue, a branch's checks, the deployments to an environment — each with its repository. At most every
// `monitorEveryMinutes` the hopper reads them and compares each one's fingerprint with the mark it keeps: the first read only
// observes, the same state never wakes it twice, and only a meaningful change is a change for it. Pure.
import { describe, expect, it } from 'vitest';
import { conductorBrief, conductorProblem, DEFAULT_CONDUCTOR, nextWake, type ChangeSeen, type Conductor, type ConductorInput } from '../../src/domain/conductors.ts';
import { MAX_WAKE_ON_MONITORS, monitorKey, monitorRead, monitorsDue, monitorWakeProblem, parseMonitor, readMonitor } from '../../src/domain/conductor-monitors.ts';
import type { MonitoredPullRequest } from '../../src/domain/monitors.ts';

const T0 = '2026-12-03T10:00:00.000Z';
const at = (minutes: number): Date => new Date(Date.parse(T0) + minutes * 60_000);
const iso = (minutes: number): string => at(minutes).toISOString();
const input = (o: Partial<ConductorInput> = {}): ConductorInput => ({ ...DEFAULT_CONDUCTOR, name: 'release', role: 'release readiness', goal: 'Keep the release green.', ...o });
const conductor = (o: Partial<Conductor> = {}): Conductor => ({
  ...input({ enabled: true, wakeOnMonitors: ['pr octo/app#12'] }), id: 'c1', createdBy: 'Pat', createdAt: T0, updatedAt: T0, enabledAt: T0, ...o,
});
const pr = (o: Partial<MonitoredPullRequest> = {}): MonitoredPullRequest => ({
  url: 'https://github.com/octo/app/pull/12', state: 'open', draft: false, conflicting: false, checks: 'pending', headCommittedAt: T0, reviews: [], ...o,
});
const none = new Set<string>();
const M = parseMonitor('pr octo/app#12')!;

describe('the objects a conductor watches (issue #3177 part 5)', () => {
  it('watches none by default, and reads them every 5 minutes', () => {
    expect(DEFAULT_CONDUCTOR.wakeOnMonitors).toEqual([]);
    expect(DEFAULT_CONDUCTOR.monitorEveryMinutes).toBe(5);
    expect(conductorProblem(input(), [])).toBeUndefined();
  });

  it('takes a pull request, an issue, a branch and a deployment, each with its repository', () => {
    expect(parseMonitor('pr octo/app#12')).toEqual({ kind: 'pull_request', repo: 'octo/app', number: 12 });
    expect(parseMonitor('issue octo/app#3')).toEqual({ kind: 'issue', repo: 'octo/app', number: 3 });
    expect(parseMonitor('branch octo/app@release/1.2')).toEqual({ kind: 'branch', repo: 'octo/app', branch: 'release/1.2' });
    expect(parseMonitor('deployment octo/app@production')).toEqual({ kind: 'deployment', repo: 'octo/app', environment: 'production' });
    expect(monitorKey(parseMonitor('PR Octo/App#12')!)).toBe('pr octo/app#12');
    expect(conductorProblem(input({ wakeOnMonitors: ['pr octo/app#12', 'branch octo/app@main'], monitorEveryMinutes: 10 }), [])).toBeUndefined();
  });

  it('refuses one with no repository, one named twice, too many, and a read interval out of bounds', () => {
    expect(monitorWakeProblem(['pr 12'])).toMatch(/pr 12 is nothing a conductor watches/);
    expect(monitorWakeProblem(['branch main'])).toMatch(/branch main/);
    expect(monitorWakeProblem(['signal incident:*'])).toMatch(/signal incident/);
    expect(monitorWakeProblem(['pr octo/app#12', 'PR Octo/App#12'])).toMatch(/twice/);
    expect(monitorWakeProblem(Array.from({ length: MAX_WAKE_ON_MONITORS + 1 }, (_, i) => `issue octo/app#${i}`))).toMatch(String(MAX_WAKE_ON_MONITORS));
    expect(monitorWakeProblem([], 0)).toMatch(/1 to 1440 minutes/);
    expect(conductorProblem(input({ wakeOnMonitors: ['pr 12'] }), [])).toMatch(/nothing a conductor watches/);
  });

  it('reads them only when due: never read, or read the interval ago', () => {
    expect(monitorsDue(undefined, 5, at(0))).toBe(true);
    expect(monitorsDue(iso(0), 5, at(4))).toBe(false);
    expect(monitorsDue(iso(0), 5, at(5))).toBe(true);
    expect(monitorsDue(iso(0), undefined, at(5))).toBe(true);
    expect(monitorsDue(iso(0), 10, at(5))).toBe(false);
  });

  it('the first read only observes; the same state changes nothing; a meaningful change is a change once', () => {
    const first = monitorRead(M, pr(), undefined, at(1));
    expect(first.change).toBeUndefined();
    expect(first.mark?.fingerprint).toEqual(expect.any(String));
    const same = monitorRead(M, pr(), first.mark, at(6));
    expect(same).toEqual({});
    // Checks that start again are a change, but not a meaningful one: the mark moves, nothing wakes.
    const quiet = monitorRead(M, pr({ checks: 'pending', draft: false, headCommittedAt: T0 }), { ...first.mark!, fingerprint: 'old' }, at(7));
    expect(quiet.change).toBeUndefined();
    const passed = monitorRead(M, pr({ checks: 'passing' }), first.mark, at(11));
    expect(passed.change).toEqual({ watch: 'pr octo/app#12', note: 'https://github.com/octo/app/pull/12 changed: its checks passed' });
    expect(monitorRead(M, pr({ checks: 'passing' }), passed.mark, at(16))).toEqual({});
  });

  it('an object it saw that is gone is a change once; one it never saw is a problem, not a change', () => {
    const seen = monitorRead(M, pr(), undefined, at(1)).mark;
    const gone = monitorRead(M, pr({ state: 'not_found' }), seen, at(6));
    expect(gone.change?.note).toBe('https://github.com/octo/app/pull/12 is no pull request');
    expect(monitorRead(M, pr({ state: 'not_found' }), gone.mark, at(11))).toEqual({ problem: 'https://github.com/octo/app/pull/12 is no pull request' });
    expect(monitorRead(M, pr({ state: 'not_found' }), undefined, at(1))).toEqual({ problem: 'https://github.com/octo/app/pull/12 is no pull request' });
    // Not read whole: the mark stays, and the conductor is told nothing.
    expect(monitorRead(M, pr({ checks: 'unknown' }), seen, at(6))).toEqual({ problem: expect.stringMatching(/cannot read the checks/) });
  });

  it('reads each kind through the reads the user\'s connection gives, and says so when there are none', async () => {
    const reads = { monitoredPullRequest: async (repo: string, n: number) => pr({ url: `${repo}#${n}` }) };
    await expect(readMonitor(reads, M)).resolves.toMatchObject({ url: 'octo/app#12' });
    await expect(readMonitor({}, parseMonitor('branch octo/app@main')!)).rejects.toThrow(/connect GitHub/);
  });

  it('a change of what it watches wakes it as it comes, no sooner than the wake gap, or at the heartbeat', () => {
    const change: ChangeSeen = { type: 'monitor', at: iso(3), monitor: { watch: 'pr octo/app#12', note: 'its checks failed' } };
    expect(nextWake({ conductor: conductor(), events: [change], ownJobs: none, now: at(4) })).toMatchObject({ kind: 'turn', trigger: 'monitor', event: 'pr octo/app#12' });
    const recent = conductor({ lastTurn: { jobId: 't1', trigger: 'person', startedAt: iso(2), endedAt: iso(2) } });
    expect(nextWake({ conductor: recent, events: [change], ownJobs: none, now: at(4) })).toBeUndefined();
    expect(nextWake({ conductor: conductor({ wakeOnEvent: false }), events: [change], ownJobs: none, now: at(4) })).toBeUndefined();
    expect(nextWake({ conductor: conductor({ wakeOnEvent: false }), events: [change], ownJobs: none, now: at(61) })).toMatchObject({ kind: 'turn', trigger: 'heartbeat' });
  });

  it('names the object and the monitor\'s note in the brief', () => {
    const changes: ChangeSeen[] = [{ type: 'monitor', at: iso(3), monitor: { watch: 'pr octo/app#12', note: 'https://github.com/octo/app/pull/12 changed: its checks failed' } }];
    const brief = conductorBrief({ conductor: conductor(), trigger: 'monitor', event: 'pr octo/app#12', changes, reports: [], at: iso(4) });
    expect(brief).toContain('something you watch changed (pr octo/app#12)');
    expect(brief).toContain('its checks failed');
  });
});
