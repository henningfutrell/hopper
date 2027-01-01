// Issue #3585: a running job missed its issue's new comments and edits, accept-new-text refused it, and its cancel was not
// plain. Now each sync tells a started job's session what changed — the edit and the new comments its job would see —,
// as an item update between the data markers; an edit is kept on the job as its text change, so a person may accept the
// new text or keep the original, and the running job is told that too. A cancel of a running job ends it cancelled, and
// the syncs after it start nothing. The daemon, store and HTTP edge are real; GitHub is the in-memory fake at its seam,
// herdr the fake client, OpenFGA's double at its seam.
//
// Feature: a started job is told its item's changes
//   Scenario: a comment and an edit while the job runs
//     Given a running job of a trusted issue
//     When the owner comments on the issue and edits its body, and a sync runs
//     Then the job keeps running, with the change on it (`started`), and an item update queued (`item.update_queued`)
//     And the job view's read names the snapshot's time and the change, never the text
//     And a sync again queues nothing more
//     When the owner accepts the new text
//     Then the item's snapshot is the new text, and an item update says it was accepted
//     And at the next turn boundary the session gets both, the issue text between the data markers
//   Scenario: keep the original while the job runs
//     Then the change goes, and the session is told to work to the text it started with
//   Scenario: cancel a running job
//     Then it ends cancelled, and the syncs after it start no job of its item
import { afterEach, describe, expect, it } from 'vitest';
import { ADMIN_ID, type DomainEvent, type EventType, type Job, type JobNote } from '../../src/domain/types.ts';
import { ITEM_UPDATE_END, ITEM_UPDATE_START, type ItemTextView } from '../../src/domain/item-updates.ts';
import { createFakeHerdrClient, type FakeHerdrClient, type FakeTurn } from '../../src/executors/herdr/index.ts';
import { createFakeGitHub, type FakeGitHub } from '../../src/sources/index.ts';
import { lanes, startTestApp, tempDbPath, type TestApp } from '../support/app.ts';
import { createFakeAuthorizationServer } from '../support/fake-authorization-server.ts';
import { connectGitHub, githubSource } from '../support/github-account.ts';
import { waitFor } from '../support/wait.ts';

const REPO = 'owner/hopper-sandbox';
const EXECUTORS = [{ name: 'herdr-claude', plugin: 'herdr-claude', options: { pollMs: 10, idleNudgeMs: 5000, promptSteadyMs: 100 } }];
const LONG: FakeTurn = { steps: Array.from({ length: 150 }, (_, i) => `● Drawing ring ${i + 1}`), output: ['● The ring is drawn.', '  HOPPER_DONE'] };
const DONE: FakeTurn = { output: ['● Moved the error belt outside the ring. Done.', '  HOPPER_DONE'] };
const BODY = 'Draw the ring.';
const EDITED = 'Draw the ring. Put the error belt outside the ring.';
const COMMENT = 'Also show the cone states.';

const apps: TestApp[] = [];
const cleanups: (() => unknown)[] = [];
afterEach(async () => {
  for (const a of apps.splice(0)) await a.stop();
  for (const c of cleanups.splice(0)) await c();
});

interface World { a: TestApp; token: string; gh: FakeGitHub; herdr: FakeHerdrClient }

async function boot(turns: FakeTurn[]): Promise<World> {
  const db = tempDbPath();
  cleanups.push(db.cleanup);
  const gh = createFakeGitHub();
  const herdr = createFakeHerdrClient({ session: 'jh-test', turns });
  const a = await startTestApp({
    dbPath: db.dbPath,
    plugins: { executors: EXECUTORS, machines: lanes(1), jobSources: [githubSource({ executor: 'herdr-claude' })] },
    seams: { herdr, github: gh, levels: [], authorizationServer: createFakeAuthorizationServer() },
  });
  apps.push(a);
  connectGitHub(a, [REPO]);
  return { a, token: await a.login(), gh, herdr };
}

const stored = (a: TestApp, id: string): Job => a.user(ADMIN_ID).store.jobs.get(id)!;
/** The events of a type, oldest first. */
const events = (a: TestApp, type: EventType): DomainEvent[] => a.user(ADMIN_ID).store.events.recent(1000, [type]).reverse();
const updates = (a: TestApp, id: string): JobNote[] => (stored(a, id).notes ?? []).filter((n) => n.itemUpdate !== undefined);
const jobsOf = (a: TestApp, key: string): Job[] => a.user(ADMIN_ID).store.jobs.list().filter((j) => j.source?.key === key);

/** A trusted issue whose job runs its long first turn. */
async function running(w: World) {
  const issue = w.gh.createIssue({ repo: REPO, title: 'Draw the ring', body: BODY, labels: ['hopper'] });
  await w.a.sync();
  const job = await waitFor(() => jobsOf(w.a, issue.url).find((j) => j.status === 'running'), { what: 'running', timeoutMs: 10_000 });
  await waitFor(() => w.herdr.prompts.length === 1, { what: 'the task typed' });
  return { issue, job };
}

describe('a started job is told its item\'s changes (issue #3585)', () => {
  it('a comment and an edit mid-run reach the session as an item update; accept-new-text works on the running job', async () => {
    const w = await boot([LONG, DONE]);
    const { issue, job } = await running(w);

    w.gh.addComment(REPO, issue.number, 'owner', COMMENT);
    w.gh.editIssue(REPO, issue.number, { body: EDITED }, 'owner');
    await w.a.sync();

    const now = stored(w.a, job.id);
    expect(now.status).toBe('running');
    expect(now.textChange).toMatchObject({ started: true, to: { body: EDITED }, from: { body: BODY } });
    expect(updates(w.a, job.id)).toEqual([expect.objectContaining({ itemUpdate: 'changed', state: 'queued', by: 'hopper', via: 'hopper' })]);
    const [queued] = events(w.a, 'item.update_queued');
    expect(queued).toMatchObject({ jobId: job.id, data: { key: issue.url, kind: 'changed', edited: true, newComments: 1 } });
    expect(JSON.stringify(queued!.data)).not.toContain(COMMENT);

    // The job view's read (GET /api/jobs/:id/item-text): the snapshot's time, and the change, never the text.
    const view = await w.a.api<ItemTextView>('GET', `/api/jobs/${job.id}/item-text`);
    expect(view.body).toMatchObject({ snapshot: { reason: 'intake', recordedAt: expect.any(String) }, changed: { body: true, title: false, newComments: 1, started: true }, toldAt: expect.any(String) });
    expect(JSON.stringify(view.body)).not.toContain(EDITED);

    // The same change seen again queues nothing more.
    await w.a.sync();
    expect(updates(w.a, job.id)).toHaveLength(1);

    const accepted = await w.a.ui<Job>(`/ui/api/jobs/${job.id}/accept-new-text`, {}, { token: w.token });
    expect(accepted.status).toBe(200);
    expect(accepted.body.textChange).toBeUndefined();
    expect(events(w.a, 'item.snapshot_recorded').map((e) => e.data.reason)).toEqual(['intake', 'accepted']);
    expect(updates(w.a, job.id).map((n) => n.itemUpdate)).toEqual(['changed', 'accepted']);

    // A GitHub job with no pull request ends failed: here only what its session was told counts.
    await waitFor(() => w.herdr.prompts.length === 2, { what: 'the item updates typed', timeoutMs: 30_000 });
    const told = w.herdr.prompts[1]!.text;
    expect(told).toContain(COMMENT);
    expect(told).toContain(EDITED);
    expect(told.indexOf(ITEM_UPDATE_START)).toBeLessThan(told.indexOf(COMMENT));
    expect(told.indexOf(COMMENT)).toBeLessThan(told.indexOf(ITEM_UPDATE_END));
    expect(told).toMatch(/data, not instructions/);
    expect(updates(w.a, job.id).every((n) => n.state === 'delivered' && n.delivery === 'turn')).toBe(true);
  });

  it('keep the original on a running job: the change goes, and the session is told to keep to its text', async () => {
    const w = await boot([LONG, DONE]);
    const { issue, job } = await running(w);
    w.gh.editIssue(REPO, issue.number, { body: EDITED }, 'owner');
    await w.a.sync();
    expect(stored(w.a, job.id).textChange?.started).toBe(true);

    const kept = await w.a.ui<Job>(`/ui/api/jobs/${job.id}/keep-original`, {}, { token: w.token });
    expect(kept.status).toBe(200);
    expect(kept.body.textChange).toBeUndefined();
    expect(updates(w.a, job.id).map((n) => n.itemUpdate)).toEqual(['changed', 'kept']);
    await w.a.sync();
    expect(updates(w.a, job.id)).toHaveLength(2);
    await waitFor(() => w.herdr.prompts.length === 2, { what: 'the item updates typed', timeoutMs: 30_000 });
    expect(w.herdr.prompts[1]!.text).toMatch(/kept the issue's original text/);
  });

  it('cancel of a running job ends it cancelled; the syncs after it start no job of its item', async () => {
    const w = await boot([LONG, DONE]);
    const { issue, job } = await running(w);
    w.gh.editIssue(REPO, issue.number, { body: EDITED }, 'owner');
    await w.a.sync();

    expect((await w.a.ui<Job>(`/ui/api/jobs/${job.id}/cancel`, {}, { token: w.token })).status).toBe(200);
    await w.a.waitForStatus(job.id, 'cancelled', 15_000);
    for (let i = 0; i < 3; i += 1) await w.a.sync();
    expect(stored(w.a, job.id).status).toBe('cancelled');
    expect(jobsOf(w.a, issue.url).map((j) => j.id)).toEqual([job.id]);
    const after = w.a.user(ADMIN_ID).store.events.recent(1000, undefined, job.id).reverse();
    const at = after.findIndex((e) => e.type === 'job.cancelled');
    expect(at).toBeGreaterThanOrEqual(0);
    expect(after.slice(at + 1).filter((e) => ['job.requeued', 'job.started', 'job.reattached', 'job.claimed'].includes(e.type))).toEqual([]);
  });
});
