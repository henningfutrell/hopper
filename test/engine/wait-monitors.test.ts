// Issue #3175: a wait on a pull request's change, swept by the wait checks against the real database. While the pull
// request's fingerprint stays the same the job stays parked, past its check-in too; a meaningful change wakes it once, and
// the fingerprint it woke for is recorded. A second hopper on the same database goes on from the mark the first one kept.
import { randomUUID } from 'node:crypto';
import { afterEach, describe, expect, it } from 'vitest';
import type { MonitoredIssue, MonitoredBranch, MonitoredPullRequest } from '../../src/domain/monitors.ts';
import type { MonitoredDeployment } from '../../src/domain/deployment-monitors.ts';
import type { ExecutorRegistry, UserStore } from '../../src/domain/ports.ts';
import type { Job, JobWait } from '../../src/domain/types.ts';
import { DEADLINE_MS, MAX_EVERY_MS } from '../../src/domain/wait-checks.ts';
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

/** A hopper whose source answers `pr()` for the monitored pull request, its reads counted. */
function hopper(url: string, pr: () => MonitoredPullRequest | undefined) {
  const store = openUserStore({ url, clock, idGen: randomUUID });
  opened.push(store);
  const reads = { n: 0 };
  const checks = createWaitChecks({
    store, clock, executors: noExecutors, stopping: () => false, trigger: () => {}, ownCommandGraceMs: 300_000,
    waitReads: { async endedWatched() { return []; }, async monitoredPullRequest() { reads.n++; return pr(); } },
  }, { owner: randomUUID() });
  return { store, checks, reads };
}

function waitingJob(store: UserStore, wait: Partial<JobWait> = {}): Job {
  const job = store.jobs.create({ executor: 'x', payload: {} }, 50, { source: 's', kind: 'github', key: 'https://github.com/octo/tools/issues/7', repo: 'octo/tools', number: 7 });
  return store.jobs.update(job.id, { status: 'waiting_on', wait: { for: 'any change of PR 8', since: new Date(now).toISOString(), on: { kind: 'pull_request', number: 8, about: 'change' }, ...wait } });
}

const ended = (s: UserStore, id: string) => s.events.recent(50, ['job.wait_ended'], id);

describe('a wake-on-change monitor on a pull request (issue #3175)', () => {
  it('stays parked while the fingerprint is the same, past its check-in; a meaningful change wakes it once', async () => {
    const url = testDatabaseUrl();
    let pr: MonitoredPullRequest = { url: URL, state: 'open', checks: 'pending', headCommittedAt: new Date(T0 - 60_000).toISOString(), reviews: [] };
    const a = hopper(url, () => pr);
    const job = waitingJob(a.store, { checkLine: 'in 5m' });

    await a.checks.run();
    const first = a.store.jobs.get(job.id)!.wait!.check!;
    expect(first).toMatchObject({ condition: { kind: 'pr_changed', repo: 'octo/tools', number: 8 }, monitor: { observed: { checks: 'pending' } } });
    for (now = T0; now < T0 + 6 * 3600_000; now += MAX_EVERY_MS / 3) await a.checks.run();
    expect(a.store.jobs.get(job.id)!.status).toBe('waiting_on');
    expect(ended(a.store, job.id)).toHaveLength(0);
    expect(a.store.jobs.get(job.id)!.wait!.check!.monitor!.fingerprint).toBe(first.monitor!.fingerprint);
    expect(a.reads.n).toBeGreaterThan(2);

    pr = { ...pr, checks: 'passing' };
    now += MAX_EVERY_MS;
    await a.checks.run();
    expect(a.store.jobs.get(job.id)!.status).toBe('queued');
    const data = ended(a.store, job.id)[0]!.data as { note: string; check: string };
    expect(data.note).toBe(`${URL} changed: its checks passed`);
    expect(data.check).toMatch(/^pr_changed:octo\/tools#8@[0-9a-f]{16}$/);
    expect(data.check).not.toContain(first.monitor!.fingerprint);
  });

  it('a change that is not meaningful moves the mark; another hopper goes on from it', async () => {
    const url = testDatabaseUrl();
    let pr: MonitoredPullRequest = { url: URL, state: 'open', checks: 'passing', reviews: [] };
    const a = hopper(url, () => pr), b = hopper(url, () => pr);
    const job = waitingJob(a.store);
    await a.checks.run();
    const mark = a.store.jobs.get(job.id)!.wait!.check!.monitor!;

    pr = { ...pr, checks: 'pending' };
    now += MAX_EVERY_MS;
    await b.checks.run();
    const moved = b.store.jobs.get(job.id)!.wait!.check!;
    expect(moved.monitor!.fingerprint).not.toBe(mark.fingerprint);
    expect(moved.result).toContain('in no way that wakes the job');
    expect(b.store.jobs.get(job.id)!.status).toBe('waiting_on');

    pr = { ...pr, reviews: [{ state: 'changes_requested', submittedAt: new Date(now).toISOString() }] };
    now += MAX_EVERY_MS;
    await a.checks.run();
    expect(ended(a.store, job.id)[0]!.data).toMatchObject({ note: `${URL} changed: it got a review that asks for changes` });
  });

  it('with no change past its deadline: overdue once, and still parked', async () => {
    const url = testDatabaseUrl();
    const a = hopper(url, () => ({ url: URL, state: 'open', reviews: [] }));
    const job = waitingJob(a.store);
    for (now = T0; now <= T0 + DEADLINE_MS + MAX_EVERY_MS; now += MAX_EVERY_MS) await a.checks.run();
    expect(a.store.jobs.get(job.id)!.status).toBe('waiting_on');
    expect(a.store.events.recent(10, ['job.wait_overdue'], job.id)).toHaveLength(1);
  });

  it('a source that reads no pull request: the check says so, and the wait is broken', async () => {
    const url = testDatabaseUrl();
    const a = hopper(url, () => undefined);
    const job = waitingJob(a.store);
    await a.checks.run();
    expect(a.store.jobs.get(job.id)!.wait!.check).toMatchObject({ result: 'the job\'s source reads no pull request, so the hopper cannot read octo/tools#8', brokenAt: new Date(now).toISOString() });
  });
});

describe('a wake-on-change monitor on an issue (issue #3175 part 2)', () => {
  const ISSUE = 'https://github.com/octo/tools/issues/12';
  it('stays parked while the issue\'s fingerprint is the same; a new comment wakes it once', async () => {
    const url = testDatabaseUrl();
    let issue: MonitoredIssue = { url: ISSUE, state: 'open', title: 't', body: 'b', labels: [], assignees: [], comments: [] };
    const store = openUserStore({ url, clock, idGen: randomUUID });
    opened.push(store);
    const checks = createWaitChecks({
      store, clock, executors: noExecutors, stopping: () => false, trigger: () => {}, ownCommandGraceMs: 300_000,
      waitReads: { async endedWatched() { return []; }, async monitoredIssue() { return issue; } },
    }, { owner: randomUUID() });
    const job = waitingJob(store, { for: 'any change of issue 12', on: { kind: 'item', number: 12, about: 'change' }, checkLine: 'in 5m' });

    await checks.run();
    expect(store.jobs.get(job.id)!.wait!.check).toMatchObject({ condition: { kind: 'issue_changed', repo: 'octo/tools', number: 12 }, monitor: { observed: { comments: 0 } } });
    for (now = T0; now < T0 + 3 * 3600_000; now += MAX_EVERY_MS / 3) await checks.run();
    expect(store.jobs.get(job.id)!.status).toBe('waiting_on');

    issue = { ...issue, comments: [{ id: 3, createdAt: new Date(now).toISOString() }] };
    now += MAX_EVERY_MS;
    await checks.run();
    expect(store.jobs.get(job.id)!.status).toBe('queued');
    expect(ended(store, job.id)[0]!.data).toMatchObject({ note: `${ISSUE} changed: it got 1 new comment`, check: expect.stringMatching(/^issue_changed:octo\/tools#12@[0-9a-f]{16}$/) });
  });

  it('a source that reads no issue: the check says so, and the wait is broken', async () => {
    const url = testDatabaseUrl();
    const a = hopper(url, () => undefined);
    const job = waitingJob(a.store, { on: { kind: 'item', number: 12, about: 'change' } });
    await a.checks.run();
    expect(a.store.jobs.get(job.id)!.wait!.check).toMatchObject({ result: 'the job\'s source reads no issue, so the hopper cannot read octo/tools#12', brokenAt: new Date(now).toISOString() });
  });
});

describe('a wake-on-change monitor on a branch\'s checks (issue #3175 part 3)', () => {
  const PIPE = 'https://github.com/octo/tools/commits/main';
  it('stays parked while the tip and its checks are the same; the checks of a new tip ending wakes it once', async () => {
    const url = testDatabaseUrl();
    let pipe: MonitoredBranch = { url: PIPE, state: 'found', head: 'a'.repeat(40), checks: [{ name: 'test', state: 'passing' }] };
    const store = openUserStore({ url, clock, idGen: randomUUID });
    opened.push(store);
    const asked: string[] = [];
    const checks = createWaitChecks({
      store, clock, executors: noExecutors, stopping: () => false, trigger: () => {}, ownCommandGraceMs: 300_000,
      waitReads: { async endedWatched() { return []; }, async monitoredBranch(_job, repo, branch) { asked.push(`${repo}@${branch}`); return pipe; } },
    }, { owner: randomUUID() });
    const job = waitingJob(store, { for: 'the checks of main', on: { kind: 'branch', branch: 'main' }, checkLine: 'in 5m' });

    await checks.run();
    expect(store.jobs.get(job.id)!.wait!.check).toMatchObject({ condition: { kind: 'branch_changed', repo: 'octo/tools', branch: 'main' }, monitor: { observed: { checks: 'passing' } } });
    pipe = { ...pipe, head: 'b'.repeat(40), checks: [{ name: 'test', state: 'pending' }] };
    for (now = T0; now < T0 + 3 * 3600_000; now += MAX_EVERY_MS / 3) await checks.run();
    expect(store.jobs.get(job.id)!.status).toBe('waiting_on');
    expect(asked.every((a) => a === 'octo/tools@main')).toBe(true);

    pipe = { ...pipe, checks: [{ name: 'test', state: 'failing' }] };
    now += MAX_EVERY_MS;
    await checks.run();
    expect(store.jobs.get(job.id)!.status).toBe('queued');
    expect(ended(store, job.id)[0]!.data).toMatchObject({ note: `${PIPE} changed: its checks failed at bbbbbbb: test`, check: expect.stringMatching(/^branch_changed:octo\/tools@main@[0-9a-f]{16}$/) });
  });

  it('a source that reads no branch: the check says so, and the wait is broken', async () => {
    const url = testDatabaseUrl();
    const a = hopper(url, () => undefined);
    const job = waitingJob(a.store, { on: { kind: 'branch', branch: 'main' } });
    await a.checks.run();
    expect(a.store.jobs.get(job.id)!.wait!.check).toMatchObject({ result: 'the job\'s source reads no branch, so the hopper cannot read octo/tools@main', brokenAt: new Date(now).toISOString() });
  });
});

describe('a wake-on-change monitor on the deployments to an environment (issue #3175 part 4)', () => {
  const DEPLOYS = 'https://github.com/octo/tools/deployments/production';
  it('stays parked while the newest deployment is the same; a deployment that succeeds wakes it once', async () => {
    const url = testDatabaseUrl();
    let read: MonitoredDeployment = { url: DEPLOYS, state: 'found', deployment: { id: 11, sha: 'a'.repeat(40), status: 'success' } };
    const store = openUserStore({ url, clock, idGen: randomUUID });
    opened.push(store);
    const asked: string[] = [];
    const checks = createWaitChecks({
      store, clock, executors: noExecutors, stopping: () => false, trigger: () => {}, ownCommandGraceMs: 300_000,
      waitReads: { async endedWatched() { return []; }, async monitoredDeployment(_job, repo, environment) { asked.push(`${repo}@${environment}`); return read; } },
    }, { owner: randomUUID() });
    const job = waitingJob(store, { for: 'the release to reach production', on: { kind: 'deployment', environment: 'production' }, checkLine: 'in 5m' });

    await checks.run();
    expect(store.jobs.get(job.id)!.wait!.check).toMatchObject({ condition: { kind: 'deployment_changed', repo: 'octo/tools', environment: 'production' }, monitor: { observed: { deployment: 11, status: 'success' } } });
    read = { ...read, deployment: { id: 11, sha: 'a'.repeat(40), status: 'success' } };
    for (now = T0; now < T0 + 3 * 3600_000; now += MAX_EVERY_MS / 3) await checks.run();
    expect(store.jobs.get(job.id)!.status).toBe('waiting_on');
    expect(asked.every((a) => a === 'octo/tools@production')).toBe(true);

    read = { ...read, deployment: { id: 12, sha: 'b'.repeat(40), status: 'in_progress' } };
    now += MAX_EVERY_MS;
    await checks.run();
    expect(store.jobs.get(job.id)!.status).toBe('queued');
    expect(ended(store, job.id)[0]!.data).toMatchObject({ note: `${DEPLOYS} changed: a new deployment of bbbbbbb started; it is in progress`, check: expect.stringMatching(/^deployment_changed:octo\/tools@production@[0-9a-f]{16}$/) });
  });

  it('a source that reads no deployment: the check says so, and the wait is broken', async () => {
    const url = testDatabaseUrl();
    const a = hopper(url, () => undefined);
    const job = waitingJob(a.store, { on: { kind: 'deployment', environment: 'production' } });
    await a.checks.run();
    expect(a.store.jobs.get(job.id)!.wait!.check).toMatchObject({ result: 'the job\'s source reads no deployment, so the hopper cannot read octo/tools@production', brokenAt: new Date(now).toISOString() });
  });
});
