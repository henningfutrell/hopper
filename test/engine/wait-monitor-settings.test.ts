// Issue #3175 part 7: the monitor settings, read by the wait checks against the real database at each pass. A kind turned off
// makes the wait the one it was before the monitor, and turned on again a monitor; `end` wakes the job at the deadline the
// settings give; `park` keeps it parked with no overdue notice; `everyMinutes` caps the time between checks.
import { randomUUID } from 'node:crypto';
import { afterEach, describe, expect, it } from 'vitest';
import type { MonitoredPullRequest } from '../../src/domain/monitors.ts';
import { NO_MONITOR_SETTINGS, type MonitorSettings } from '../../src/domain/monitor-settings.ts';
import type { ExecutorRegistry, UserStore } from '../../src/domain/ports.ts';
import type { Job } from '../../src/domain/types.ts';
import { createWaitChecks } from '../../src/engine/wait-checks.ts';
import { openUserStore } from '../../src/store/user-store.ts';
import { testDatabaseUrl } from '../support/database.ts';

const T0 = Date.parse('2026-12-03T10:00:00.000Z');
const URL = 'https://github.com/octo/tools/pull/8';
let now = T0;
const clock = { now: () => new Date(now) };
const opened: UserStore[] = [];
const noExecutors = { get: () => undefined, names: () => [] } as unknown as ExecutorRegistry;

afterEach(() => {
  for (const s of opened.splice(0)) s.close();
  now = T0;
});

function hopper(pr: () => MonitoredPullRequest) {
  const store = openUserStore({ url: testDatabaseUrl(), clock, idGen: randomUUID });
  opened.push(store);
  const reads = { pr: 0, ended: 0 };
  const checks = createWaitChecks({
    store, clock, executors: noExecutors, stopping: () => false, trigger: () => {}, ownCommandGraceMs: 300_000,
    waitReads: { async endedWatched() { reads.ended++; return []; }, async monitoredPullRequest() { reads.pr++; return pr(); } },
  }, { owner: randomUUID() });
  return { store, checks, reads };
}

function waitingJob(store: UserStore): Job {
  const job = store.jobs.create({ executor: 'x', payload: {} }, 50, { source: 'github', kind: 'github', key: 'https://github.com/octo/tools/issues/7', repo: 'octo/tools', number: 7 });
  return store.jobs.update(job.id, { status: 'waiting_on', wait: { for: 'any change of PR 8', since: new Date(now).toISOString(), on: { kind: 'pull_request', number: 8, about: 'change' } } });
}

const set = (store: UserStore, s: Partial<MonitorSettings>) => store.settings.setMonitorSettings({ ...NO_MONITOR_SETTINGS, ...s });
const events = (s: UserStore, type: string, id: string) => s.events.recent(50, [type as never], id);
const quiet: MonitoredPullRequest = { url: URL, state: 'open', checks: 'pending', reviews: [] };

describe('the monitor settings in the wait checks (issue #3175 part 7)', () => {
  it('a kind turned off makes the wait the pull request\'s end; turned on again, a monitor, with no restart', async () => {
    const a = hopper(() => quiet);
    set(a.store, { repos: { 'octo/tools': { kinds: { pull_request: false } } } });
    const job = waitingJob(a.store);
    await a.checks.run();
    expect(a.store.jobs.get(job.id)!.wait!.check!.condition).toEqual({ kind: 'items_ended', refs: [{ kind: 'issue', repo: 'octo/tools', number: 8 }] });
    expect(a.reads.pr).toBe(0);

    set(a.store, {});
    now += 60_000;
    await a.checks.run();
    expect(a.store.jobs.get(job.id)!.wait!.check!.condition).toEqual({ kind: 'pr_changed', repo: 'octo/tools', number: 8 });
    expect(a.reads.pr).toBe(1);
    expect(a.store.jobs.get(job.id)!.status).toBe('waiting_on');
  });

  it('`end` wakes the job at the deadline the settings give, with no change', async () => {
    const a = hopper(() => quiet);
    const job = waitingJob(a.store);
    await a.checks.run();
    set(a.store, { all: { deadlineHours: 1, atBound: 'end' } });
    for (; now < T0 + 50 * 60_000; now += 5 * 60_000) await a.checks.run();
    expect(a.store.jobs.get(job.id)!.status).toBe('waiting_on');
    for (; now <= T0 + 2 * 3600_000; now += 5 * 60_000) await a.checks.run();
    expect(a.store.jobs.get(job.id)!.status).toBe('queued');
    const data = events(a.store, 'job.wait_ended', job.id)[0]!.data as { note: string };
    expect(data.note).toContain('the monitor\'s deadline passed (2026-12-03T11:00:00.000Z)');
    expect(events(a.store, 'job.wait_overdue', job.id)).toHaveLength(0);
  });

  it('`park` keeps the job parked past its deadline with no overdue notice; `everyMinutes` caps the time between checks', async () => {
    const a = hopper(() => quiet);
    set(a.store, { sources: { github: { deadlineHours: 1, atBound: 'park', everyMinutes: 2 } } });
    const job = waitingJob(a.store);
    for (; now < T0 + 3 * 3600_000; now += 60_000) await a.checks.run();
    const w = a.store.jobs.get(job.id)!;
    expect(w.status).toBe('waiting_on');
    expect(events(a.store, 'job.wait_overdue', job.id)).toHaveLength(0);
    expect(w.wait!.check!.deadline).toBe('2026-12-03T11:00:00.000Z');
    expect(a.reads.pr).toBeGreaterThanOrEqual(85);
  });

  it('wakes the job only for the changes the setting names (part 8), and applies a new setting at the next pass', async () => {
    let pr = quiet;
    const a = hopper(() => pr);
    set(a.store, { repos: { 'octo/tools': { changes: { pull_request: ['review'] } } } });
    const job = waitingJob(a.store);
    await a.checks.run();
    pr = { ...quiet, checks: 'passing' };
    now += 30 * 60_000;
    await a.checks.run();
    expect(a.store.jobs.get(job.id)!.status).toBe('waiting_on');
    expect(a.store.jobs.get(job.id)!.wait!.check!.result).toContain('not set to wake on: checks_passed');
    set(a.store, { repos: { 'octo/tools': { changes: { pull_request: ['review', 'checks_failed'] } } } });
    pr = { ...quiet, checks: 'failing' };
    now += 30 * 60_000;
    await a.checks.run();
    expect(a.store.jobs.get(job.id)!.status).toBe('queued');
    expect((events(a.store, 'job.wait_ended', job.id)[0]!.data as { note: string }).note).toContain(`${URL} changed: its checks failed`);
  });

  it('when never set, the deadline passes overdue once, as before', async () => {
    const a = hopper(() => quiet);
    const job = waitingJob(a.store);
    for (; now < T0 + 26 * 3600_000; now += 30 * 60_000) await a.checks.run();
    expect(a.store.jobs.get(job.id)!.status).toBe('waiting_on');
    expect(events(a.store, 'job.wait_overdue', job.id)).toHaveLength(1);
  });
});
