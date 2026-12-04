// Wake-on-change monitors on GitLab (issue #3175 part 10, design.md "Wake-on-change monitors"): a GitLab job's wait on its
// merge request (`on: pr <N> change`), an issue (`on: issue <N> change`), a branch's pipeline (`on: branch <name>`) or the
// deployments to an environment (`on: deployment <environment>`) is read by the GitLab source, with the GitLab account's token
// from the vault, and tested by the same fingerprints and changes as GitHub's. Over a fake GitLab on loopback.
//
// Feature: wake-on-change monitors read GitLab
//   Scenario: a merge request with no change wakes no job; a new approval after the wait began wakes it once; checks that fail wake it; merged ends it
//   Scenario: a merge request the number names none of ends the wait
//   Scenario: an issue's new comment, label and close each wake the job; a comment from before the wait does not
//   Scenario: a branch's pipeline: running only moves the mark; failed wakes it; a skipped job or one allowed to fail does not fail it
//   Scenario: a branch that is gone ends the wait
//   Scenario: the deployments to an environment: a new one, running and then failed each wake it once
//   Scenario: each read carries the GitLab account's token; with no account connected the read throws, so the check says why
import { afterEach, describe, expect, it } from 'vitest';
import { createGitLabAccount } from '../../src/gitlab/account.ts';
import { createGitLabSource } from '../../src/gitlab/source.ts';
import type { GitLabAccountRecord } from '../../src/domain/gitlab-account.ts';
import { branchMonitorOutcome, issueMonitorOutcome, pullRequestMonitorOutcome, type MonitorMark, type MonitorOutcome } from '../../src/domain/monitors.ts';
import { deploymentMonitorOutcome } from '../../src/domain/deployment-monitors.ts';
import { createFakeGitLab, type FakeGitLabIssue } from '../support/fake-gitlab.ts';
import { memoryAccountStore, systemOf } from '../support/system-secrets.ts';

const cleanups: (() => unknown)[] = [];
afterEach(async () => { for (const c of cleanups.splice(0).reverse()) await c(); });

const BEFORE = '2026-12-01T09:00:00Z';
const SINCE = Date.parse('2026-12-01T10:00:00Z');
const AFTER = '2026-12-01T11:00:00Z';
const NOW = Date.parse('2026-12-01T12:00:00Z');

const ISSUE: FakeGitLabIssue = { project: 'ada/tools', iid: 1, title: 'Fix the parser', description: 'x', author: 'ada', assignees: ['ada'], labels: ['hopper'], comments: [{ id: 50, at: BEFORE }] };

async function setup() {
  const gitlab = await createFakeGitLab({ issues: [{ ...ISSUE }] });
  cleanups.push(() => gitlab.close());
  gitlab.tokens.set('glpat-ada', { id: 7, username: 'ada', email: 'ada@example.com', projects: ['ada/tools'] });
  gitlab.mergeRequests.push({ project: 'ada/tools', iid: 4, closes: [1], state: 'opened', createdAt: BEFORE, pipeline: 'running', sha: 'aaa111', notes: [{ body: 'a note from before', at: BEFORE }] });
  let kept: GitLabAccountRecord | undefined;
  const account = createGitLabAccount({
    settings: { getGitLabAccount: () => (kept ? structuredClone(kept) : undefined), setGitLabAccount: (r) => { kept = r ?? undefined; } },
    secrets: systemOf(memoryAccountStore().store), clock: { now: () => new Date() }, logger: { info: () => undefined, warn: () => undefined },
  });
  await account.connect({ token: 'glpat-ada', baseUrl: gitlab.url });
  account.choose(['ada/tools']);
  const source = createGitLabSource({ name: 'gitlab-account', account });
  return { gitlab, source, account, mr: () => gitlab.mergeRequests[0]!, issue: () => gitlab.issues[0]! };
}

/** Each check in turn, keeping the mark as the sweeper does. */
function checks<T>(check: (read: T, mark: MonitorMark | undefined) => MonitorOutcome) {
  let mark: MonitorMark | undefined;
  return (read: T): MonitorOutcome => {
    const o = check(read, mark);
    if (o.mark) mark = o.mark;
    return o;
  };
}

describe('wake-on-change monitors on GitLab', () => {
  it('a merge request: no change wakes no job; a new approval wakes it once; failed checks wake it; merged ends it', async () => {
    const s = await setup();
    const read = () => s.source.monitoredPullRequest!('ada/tools', 4);
    const check = checks<Awaited<ReturnType<typeof read>>>((pr, mark) => pullRequestMonitorOutcome(pr, mark, SINCE, NOW));
    const first = await read();
    expect(first).toMatchObject({ url: `${s.gitlab.url}/ada/tools/-/merge_requests/4`, state: 'open', draft: false, conflicting: false, checks: 'pending', headCommittedAt: BEFORE });
    expect(first.reviews).toEqual([{ state: 'commented', submittedAt: BEFORE }]);
    expect(check(first).met).toBe(false);
    expect(check(await read())).toMatchObject({ met: false, result: expect.stringContaining('did not change') });
    s.mr().notes!.push({ body: 'approved this merge request', at: AFTER, system: true }, { body: 'changed the description', at: AFTER, system: true });
    const approved = check(await read());
    expect(approved).toMatchObject({ met: true, note: expect.stringContaining('it was approved'), keys: ['review'] });
    expect(check(await read()).met).toBe(false);
    s.mr().pipeline = 'failed';
    expect(check(await read())).toMatchObject({ met: true, note: expect.stringContaining('its checks failed') });
    s.mr().state = 'merged';
    expect(check(await read())).toMatchObject({ met: true, note: expect.stringContaining('it was merged') });
  });

  it('a merge request the number names none of ends the wait', async () => {
    const s = await setup();
    const pr = await s.source.monitoredPullRequest!('ada/tools', 99);
    expect(pr).toEqual({ url: `${s.gitlab.url}/ada/tools/-/merge_requests/99`, state: 'not_found' });
    expect(pullRequestMonitorOutcome(pr, undefined, SINCE, NOW).met).toBe(true);
  });

  it('an issue: a new comment, a label and its close each wake the job; a comment from before the wait does not', async () => {
    const s = await setup();
    const read = () => s.source.monitoredIssue!('ada/tools', 1);
    const check = checks<Awaited<ReturnType<typeof read>>>((i, mark) => issueMonitorOutcome(i, mark, SINCE, NOW));
    const first = await read();
    expect(first).toMatchObject({ url: `${s.gitlab.url}/ada/tools/-/issues/1`, state: 'open', title: 'Fix the parser', labels: ['hopper'], assignees: ['ada'], comments: [{ id: 50, createdAt: BEFORE }] });
    expect(check(first).met).toBe(false);
    s.issue().comments!.push({ id: 51, at: AFTER });
    expect(check(await read())).toMatchObject({ met: true, note: expect.stringContaining('it got 1 new comment') });
    s.issue().labels.push('blocked');
    expect(check(await read())).toMatchObject({ met: true, note: expect.stringContaining('+blocked') });
    s.issue().state = 'closed';
    expect(check(await read())).toMatchObject({ met: true, note: expect.stringContaining('it was closed') });
    expect((await s.source.monitoredIssue!('ada/tools', 99)).state).toBe('not_found');
  });

  it('a branch\'s pipeline: running moves the mark only; failed wakes it; skipped or allowed to fail does not fail it', async () => {
    const s = await setup();
    s.gitlab.branches.push({ project: 'ada/tools', name: 'main', sha: 'bbb222', statuses: [{ name: 'test', status: 'running' }, { name: 'docs', status: 'skipped' }] });
    const branch = () => s.gitlab.branches[0]!;
    const read = () => s.source.monitoredBranch!('ada/tools', 'main');
    const check = checks<Awaited<ReturnType<typeof read>>>((b, mark) => branchMonitorOutcome(b, mark, NOW));
    const first = await read();
    expect(first).toEqual({ url: `${s.gitlab.url}/ada/tools/-/commits/main`, state: 'found', head: 'bbb222', checks: [{ name: 'test', state: 'pending' }] });
    expect(check(first).met).toBe(false);
    branch().statuses = [{ name: 'test', status: 'success' }, { name: 'lint', status: 'failed', allowFailure: true }];
    expect(check(await read())).toMatchObject({ met: true, note: expect.stringContaining('its checks passed at bbb222') });
    branch().sha = 'ccc333';
    branch().statuses = [{ name: 'test', status: 'failed' }];
    expect(check(await read())).toMatchObject({ met: true, note: expect.stringContaining('its checks failed at ccc333: test') });
    expect(await s.source.monitoredBranch!('ada/tools', 'gone')).toEqual({ url: `${s.gitlab.url}/ada/tools/-/commits/gone`, state: 'not_found' });
  });

  it('the deployments to an environment: a new one, running and then failed each wake it once', async () => {
    const s = await setup();
    s.gitlab.deployments.push({ project: 'ada/tools', environment: 'production', id: 10, sha: 'ddd444', status: 'success' });
    const read = () => s.source.monitoredDeployment!('ada/tools', 'production');
    const check = checks<Awaited<ReturnType<typeof read>>>((d, mark) => deploymentMonitorOutcome(d, mark, NOW));
    const first = await read();
    expect(first).toEqual({ url: `${s.gitlab.url}/ada/tools/-/environments`, state: 'found', deployment: { id: 10, sha: 'ddd444', status: 'success' } });
    expect(check(first).met).toBe(false);
    s.gitlab.deployments.push({ project: 'ada/tools', environment: 'production', id: 11, sha: 'eee555', status: 'created' });
    s.gitlab.deployments.push({ project: 'ada/tools', environment: 'staging', id: 12, sha: 'fff666', status: 'running' });
    expect(check(await read())).toMatchObject({ met: true, note: expect.stringContaining('a new deployment of eee555 started'), keys: ['started'] });
    expect(check(await read()).met).toBe(false);
    s.gitlab.deployments[1]!.status = 'running';
    expect(check(await read())).toMatchObject({ met: true, note: expect.stringContaining('the deployment of eee555 is in progress') });
    s.gitlab.deployments[1]!.status = 'failed';
    expect(check(await read())).toMatchObject({ met: true, note: expect.stringContaining('the deployment of eee555 failed'), keys: ['failed'] });
    expect((await s.source.monitoredDeployment!('ada/tools', 'nowhere'))).toEqual({ url: `${s.gitlab.url}/ada/tools/-/environments`, state: 'found' });
    expect((await s.source.monitoredDeployment!('bob/other', 'production')).state).toBe('not_found');
  });

  it('each read carries the GitLab account\'s token; with no account connected the read throws', async () => {
    const s = await setup();
    s.gitlab.requests.length = 0;
    await s.source.monitoredPullRequest!('ada/tools', 4);
    await s.source.monitoredIssue!('ada/tools', 1);
    expect(s.gitlab.requests.length).toBeGreaterThan(0);
    expect(s.gitlab.requests.every((r) => r.token === 'glpat-ada')).toBe(true);
    await s.account.disconnect();
    await expect(s.source.monitoredPullRequest!('ada/tools', 4)).rejects.toThrow(/no GitLab account/);
  });
});
