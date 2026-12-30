// Dependencies after an edit (issue #3552): an issue edited after its job exists holds the job with the text change; when
// a person accepts the new text, the hopper reads the issue's dependencies again and holds the job on what it names now. A
// dependency added holds the job until that issue ends; one taken out holds it no more. Real daemon, in-memory fake GitHub
// at the GitHubApi seam, OpenFGA's double at its seam.
import { afterEach, describe, expect, it } from 'vitest';
import type { Job } from '../../src/domain/types.ts';
import { createFakeGitHub, type FakeGitHub } from '../../src/sources/index.ts';
import { startTestApp, tempDbPath, type TestApp } from '../support/app.ts';
import { waitFor } from '../support/wait.ts';
import { connectGitHub } from '../support/github-account.ts';
import { createFakeAuthorizationServer } from '../support/fake-authorization-server.ts';

const REPO = 'owner/hopper-sandbox';
const OP = '{"op":"fail","message":"the job ran"}';
const apps: TestApp[] = [];
let cleanup: (() => void) | undefined;

afterEach(async () => {
  for (const a of apps.splice(0)) await a.stop();
  cleanup?.();
});

async function boot(gh: FakeGitHub) {
  const db = tempDbPath();
  cleanup = db.cleanup;
  const plugins = { jobSources: [{ name: 'github', plugin: 'github-account', options: { enabled: true, pollSeconds: 3600, executor: 'scripted' } }] };
  const a = await startTestApp({ dbPath: db.dbPath, env: {}, seams: { github: gh, authorizationServer: createFakeAuthorizationServer() }, plugins });
  apps.push(a);
  connectGitHub(a, [REPO]);
  return a;
}

const job = async (a: TestApp, id: string) => (await a.api<Job>('GET', `/api/jobs/${id}`)).body;
const jobOf = async (a: TestApp, url: string) => (await a.api<{ jobs: Job[] }>('GET', '/api/jobs?limit=1000')).body.jobs.find((j) => j.source?.key === url)!;
const open = (j: Job) => (j.dependsOn ?? []).filter((d) => d.state === 'open').map((d) => d.number);
/** A merged pull request closes the issue (issue #3555): only a merged change meets a dependency. */
const merge = () => { const at = new Date().toISOString(); return { createdAt: at, mergedAt: at }; };
type Room = { jobs: { jobId: string; kind: string; on: string[] }[] };
const entry = async (a: TestApp, id: string) => (await a.api<Room>('GET', '/api/waiting-room')).body.jobs.find((j) => j.jobId === id);

/** Edit the issue's body, sync, and accept the new text as the owner. */
async function editAndAccept(gh: FakeGitHub, a: TestApp, token: string, number: number, id: string, body: string): Promise<Job> {
  gh.editIssue(REPO, number, { body }, 'owner');
  await a.sync();
  await waitFor(async () => (await job(a, id)).textChange, { what: 'held for the change' });
  const accepted = await a.ui<Job>(`/ui/api/jobs/${id}/accept-new-text`, {}, { token });
  expect(accepted.status).toBe(200);
  return accepted.body;
}

describe('dependencies added or taken out after the job exists (issue #3552)', () => {
  it('accepting the new text holds the job on a dependency it added, and lets go of one it took out', async () => {
    const gh = createFakeGitHub();
    const a = await boot(gh);
    const token = await a.login();
    const first = gh.createIssue({ repo: REPO, title: 'First step', body: 'not for the hopper' });
    const added = gh.createIssue({ repo: REPO, title: 'Added step', body: 'not for the hopper' });
    const issue = gh.createIssue({ repo: REPO, title: 'Do the thing', body: `${OP}\n\nDepends on #${first.number}`, labels: ['hopper'] });
    await a.sync();
    const queued = await jobOf(a, issue.url);
    expect(open(queued)).toEqual([first.number]);

    const accepted = await editAndAccept(gh, a, token, issue.number, queued.id, `${OP}\n\nDepends on #${first.number}, #${added.number}`);
    expect(open(accepted)).toEqual([first.number, added.number]);
    const [changed] = await a.events('types=job.dependencies_changed');
    expect(changed).toMatchObject({ jobId: queued.id, data: { added: [`${REPO}#${added.number}`], removed: [], open: 2, returned: false } });

    // The first dependency ends by a merged change (issue #3555): the job still waits on the one the edit added.
    gh.closeByPullRequest(REPO, first.number, merge());
    await waitFor(async () => (await job(a, queued.id)).dependsOn?.find((d) => d.number === first.number)?.state === 'ended', { what: 'the first dependency ended', timeoutMs: 15_000 });
    await waitFor(async () => (await entry(a, queued.id))?.kind === 'blocked', { what: 'blocked on the added one' });
    expect((await entry(a, queued.id))?.on).toEqual([`${REPO}#${added.number}`]);
    expect((await job(a, queued.id)).status).not.toBe('failed');

    // The edit takes the added dependency out again: nothing holds the job, and it runs.
    const again = await editAndAccept(gh, a, token, issue.number, queued.id, `${OP}\n\nDepends on #${first.number}`);
    expect(again.dependsOn).toEqual([expect.objectContaining({ number: first.number, state: 'ended' })]);
    const ran = await a.waitForStatus(queued.id, 'failed', 15_000);
    expect(ran.error).toBe('the job ran');
    const events = await a.events('types=job.dependencies_changed');
    expect(events[1]).toMatchObject({ jobId: queued.id, data: { added: [], removed: [`${REPO}#${added.number}`], open: 0, returned: false } });
  });

  it('an accepted job that has not started goes back to the waiting room when the accepted text adds an open dependency', async () => {
    const gh = createFakeGitHub();
    const a = await boot(gh);
    const token = await a.login();
    expect((await a.ui('/ui/api/queue-gate', { mode: 'review', autoAcceptPerHour: null }, { token })).status).toBe(200);
    const added = gh.createIssue({ repo: REPO, title: 'Added step', body: 'not for the hopper' });
    const issue = gh.createIssue({ repo: REPO, title: 'Do the thing', body: OP, labels: ['hopper'] });
    await a.sync();
    const queued = await jobOf(a, issue.url);
    expect(queued.dependsOn).toBeUndefined();
    gh.editIssue(REPO, issue.number, { body: `${OP}\n\nDepends on #${added.number}` }, 'owner');
    await a.sync();
    await waitFor(async () => (await job(a, queued.id)).textChange, { what: 'held for the change' });
    // A person accepts it through the queue gate first: it stays held for the change.
    expect((await a.ui('/ui/api/queue/order', { jobIds: [queued.id] }, { token })).status).toBe(200);
    await waitFor(async () => (await job(a, queued.id)).accepted === true, { what: 'accepted' });

    const accepted = await a.ui<Job>(`/ui/api/jobs/${queued.id}/accept-new-text`, {}, { token });
    expect(accepted.status).toBe(200);
    expect(accepted.body).toMatchObject({ accepted: false });
    expect(open(accepted.body)).toEqual([added.number]);
    const [changed] = await a.events('types=job.dependencies_changed');
    expect(changed?.data).toEqual({ added: [`${REPO}#${added.number}`], removed: [], open: 1, returned: true });
    await waitFor(async () => (await entry(a, queued.id))?.kind === 'blocked', { what: 'blocked in the room' });

    // Back in the room, it goes on as any job there does: here the gate auto-accepts it once the dependency ends.
    expect((await a.ui('/ui/api/queue-gate', { mode: 'auto-accept', autoAcceptPerHour: null }, { token })).status).toBe(200);
    gh.closeByPullRequest(REPO, added.number, merge());
    const ran = await a.waitForStatus(queued.id, 'failed', 15_000);
    expect(ran.error).toBe('the job ran');
  });
});
