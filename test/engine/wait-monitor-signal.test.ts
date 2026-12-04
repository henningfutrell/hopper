// Issue #3175 part 9: a monitor that makes a Signal, against the real database. With the setting `signals` on, a change that
// wakes a job is kept as a Signal about the pull request, once per state, and a job that waits on that Signal is woken at the
// next pass. Off (the default), no Signal is kept.
import { randomUUID } from 'node:crypto';
import { afterEach, describe, expect, it } from 'vitest';
import type { MonitoredPullRequest } from '../../src/domain/monitors.ts';
import { NO_MONITOR_SETTINGS, type MonitorSettings } from '../../src/domain/monitor-settings.ts';
import type { ExecutorRegistry, UserStore } from '../../src/domain/ports.ts';
import type { Job, JobWait } from '../../src/domain/types.ts';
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
  const checks = createWaitChecks({
    store, clock, executors: noExecutors, stopping: () => false, trigger: () => {}, ownCommandGraceMs: 300_000,
    waitReads: { async endedWatched() { return []; }, async monitoredPullRequest() { return pr(); } },
  }, { owner: randomUUID() });
  return { store, checks };
}

function waitingJob(store: UserStore, on: JobWait['on'], issue: number): Job {
  const job = store.jobs.create({ executor: 'x', payload: {} }, 50, { source: 'github', kind: 'github', key: `https://github.com/octo/tools/issues/${issue}`, repo: 'octo/tools', number: issue });
  return store.jobs.update(job.id, { status: 'waiting_on', wait: { for: 'a change', since: new Date(now).toISOString(), ...(on ? { on } : {}) } });
}

const set = (store: UserStore, s: Partial<MonitorSettings>) => store.settings.setMonitorSettings({ ...NO_MONITOR_SETTINGS, ...s });
const quiet: MonitoredPullRequest = { url: URL, state: 'open', checks: 'pending', reviews: [] };
const prLink = { kind: 'pull-request' as const, ref: 'octo/tools#8' };

describe('a monitor that makes a Signal (issue #3175 part 9)', () => {
  it('keeps a Signal of the change that woke the job, once per state, and wakes a job that waits on it', async () => {
    let pr = quiet;
    const a = hopper(() => pr);
    set(a.store, { repos: { 'octo/tools': { signals: true } } });
    const watcher = waitingJob(a.store, { kind: 'pull_request', number: 8, about: 'change' }, 7);
    const listener = waitingJob(a.store, { kind: 'signal', link: prLink }, 9);
    await a.checks.run();
    expect(a.store.signals.list({ link: prLink })).toHaveLength(0);

    pr = { ...quiet, checks: 'failing' };
    now += 30 * 60_000;
    await a.checks.run();
    expect(a.store.jobs.get(watcher.id)!.status).toBe('queued');
    const [signal, ...more] = a.store.signals.list({ link: prLink });
    expect(more).toHaveLength(0);
    expect(signal).toMatchObject({ sourceType: 'monitor', source: 'pull_request', trust: 'unjudged', summary: `${URL} changed: its checks failed` });
    expect(signal!.key).toMatch(/^monitor:pr_changed:octo\/tools#8@[0-9a-f]{16}$/);
    expect(Date.parse(a.store.jobs.get(listener.id)!.wait!.check!.nextCheckAt)).toBeLessThanOrEqual(now);

    now += 1000;
    await a.checks.run();
    expect(a.store.jobs.get(listener.id)!.status).toBe('queued');

    // The same state again: no second Signal.
    for (let i = 0; i < 3; i++) { now += 30 * 60_000; await a.checks.run(); }
    expect(a.store.signals.list({ link: prLink })).toHaveLength(1);
  });

  it('keeps no Signal when the setting was never set', async () => {
    let pr = quiet;
    const a = hopper(() => pr);
    const watcher = waitingJob(a.store, { kind: 'pull_request', number: 8, about: 'change' }, 7);
    await a.checks.run();
    pr = { ...quiet, checks: 'failing' };
    now += 30 * 60_000;
    await a.checks.run();
    expect(a.store.jobs.get(watcher.id)!.status).toBe('queued');
    expect(a.store.signals.list({ link: prLink })).toHaveLength(0);
  });
});
