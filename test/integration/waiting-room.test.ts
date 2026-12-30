// Issue #3025: the waiting room through the real daemon. A job the queue gate would auto-accept waits in the room by
// default, with no lane, until a person releases it; the hot tag sends it on; the wait tag holds it even when the room
// auto-launches, until the tag comes off; a job whose text says `Depends on #N` waits until the dependency pass reads that
// #N ended. A person can hold a waiting job back. The room, its acts and its setting are on the API.
import { afterEach, describe, expect, it } from 'vitest';
import type { Job } from '../../src/domain/types.ts';
import { lanes, startTestApp, tempDbPath, type TestApp } from '../support/app.ts';
import { manualItem } from '../support/manual-source.ts';
import { waitFor } from '../support/wait.ts';

let t: TestApp | undefined;
let cleanup: (() => void) | undefined;
afterEach(async () => {
  await t?.stop();
  t = undefined;
  cleanup?.();
});

async function boot(): Promise<TestApp> {
  const db = tempDbPath();
  cleanup = db.cleanup;
  t = await startTestApp({ dbPath: db.dbPath, plugins: { machines: lanes(1) }, seams: { waitingRoom: 'wait' } });
  return t;
}

const pause = (ms: number) => new Promise((r) => setTimeout(r, ms));
type Room = { settings: { disposition: string }; jobs: { jobId: string; kind: string; reason: string; ready: boolean; on: string[] }[] };
const room = async (a: TestApp): Promise<Room> => (await a.api<Room>('GET', '/api/waiting-room')).body;
const entry = async (a: TestApp, id: string) => (await room(a)).jobs.find((j) => j.jobId === id);
const inRoom = (a: TestApp, id: string, kind: string) => waitFor(async () => (await entry(a, id))?.kind === kind, { timeoutMs: 5000 });

/** Offer an item of `octo/app`, sync, and return its job. */
const offer = (a: TestApp, number: number, o: { labels?: string[]; body?: string } = {}): Promise<Job> =>
  a.pull({ op: 'echo' }, { key: `https://github.com/octo/app/issues/${number}`, repo: 'octo/app', number, labels: o.labels ?? ['hopper'], body: o.body ?? 'work' });

/** Offer the item again with new labels, as a sync reads them after a person changed them. */
async function relabel(a: TestApp, number: number, labels: string[]): Promise<void> {
  a.source.add(manualItem({ key: `https://github.com/octo/app/issues/${number}`, repo: 'octo/app', number, labels, body: 'work', prompt: JSON.stringify({ op: 'echo' }) }));
  await a.sync();
}

describe('the waiting room (issue #3025)', () => {
  it('by default a new job waits in the room, with no lane, until a person releases it', async () => {
    const a = await boot();
    const token = await a.login();
    const job = await a.pull({ op: 'echo' });
    await inRoom(a, job.id, 'default');
    await pause(300);
    const held = await a.job(job.id);
    expect(held).toMatchObject({ status: 'held', accepted: false });
    expect(held.laneId).toBeUndefined();
    expect(held.holdReason).toBe('awaiting acceptance: waiting room: the default is to wait; release it, or tag it hopper:hot');
    expect(await entry(a, job.id)).toMatchObject({ kind: 'default', ready: true });

    const r = await a.ui<{ jobs: Job[] }>('/ui/api/waiting-room/release', { jobIds: [job.id] }, { token });
    expect(r.status).toBe(200);
    await a.waitForStatus(job.id, 'finished');
    const released = (await a.events('types=job.room_released')).find((e) => e.jobId === job.id);
    expect(released?.data).toMatchObject({ reason: 'waiting room: the default is to wait; release it, or tag it hopper:hot' });
    expect((await a.events('types=job.accepted')).find((e) => e.jobId === job.id)?.data).toEqual({ by: 'user' });
  });

  it('the hot tag sends a job on at once', async () => {
    const a = await boot();
    const job = await a.pull({ op: 'echo' }, { labels: ['hopper', 'hopper:hot'] });
    await a.waitForStatus(job.id, 'finished');
    expect((await a.events('types=job.accepted')).find((e) => e.jobId === job.id)?.data).toEqual({ by: 'pre-sort' });
  });

  it('auto-launch runs a job at once, but the wait tag holds it, over the hot tag, until the tag comes off', async () => {
    const a = await boot();
    const token = await a.login();
    const set = await a.ui('/ui/api/waiting-room/settings', { disposition: 'auto-launch', waitLabels: ['hopper:wait', 'wait'], hotLabels: ['hopper:hot', 'hot'], dependencyHolds: true, overrides: [] }, { token });
    expect(set.status).toBe(200);
    expect((await room(a)).settings.disposition).toBe('auto-launch');
    const plain = await a.pull({ op: 'echo' });
    await a.waitForStatus(plain.id, 'finished');

    const tagged = await offer(a, 21, { labels: ['hopper', 'hopper:wait', 'hopper:hot'] });
    await inRoom(a, tagged.id, 'wait-tag');
    expect((await entry(a, tagged.id))?.reason).toBe('waiting room: tagged hopper:wait (it wins over hopper:hot)');
    await pause(300);
    expect((await a.job(tagged.id)).status).toBe('held');

    await relabel(a, 21, ['hopper']);
    await a.waitForStatus(tagged.id, 'finished');
  });

  it('a job that says Depends on #N waits blocked until the dependency pass reads that #N ended', async () => {
    const a = await boot();
    const token = await a.login();
    await a.ui('/ui/api/waiting-room/settings', { disposition: 'auto-launch', waitLabels: ['hopper:wait'], hotLabels: ['hopper:hot'], dependencyHolds: true, overrides: [] }, { token });
    const job = await offer(a, 31, { body: 'The second step.\n\nDepends on #30' });
    expect(job.dependsOn).toEqual([{ repo: 'octo/app', number: 30, url: 'https://github.com/octo/app/issues/30', state: 'open' }]);
    await inRoom(a, job.id, 'blocked');
    expect(await entry(a, job.id)).toMatchObject({ ready: false, on: ['octo/app#30'], reason: 'waiting room: blocked on octo/app#30' });

    a.source.endWatched('octo/app', 30, 'closed', { merged: true });
    await a.waitForStatus(job.id, 'finished', 15_000);
    const ended = (await a.events('types=job.dependency_ended')).find((e) => e.jobId === job.id);
    expect(ended?.data).toEqual({ dependency: 'octo/app#30', url: 'https://github.com/octo/app/issues/30', state: 'ended', open: 0 });
  });

  it('a dependency whose job\'s pull request merged, its issue still open, ends the hold within a tick (issue #3330)', async () => {
    const a = await boot();
    const token = await a.login();
    await a.ui('/ui/api/waiting-room/settings', { disposition: 'auto-launch', waitLabels: ['hopper:wait'], hotLabels: ['hopper:hot'], dependencyHolds: true, overrides: [] }, { token });
    const first = await offer(a, 40);
    await a.waitForStatus(first.id, 'finished');
    const job = await offer(a, 41, { body: 'The second step.\n\nDepends on #40' });
    await inRoom(a, job.id, 'blocked');
    // Let a dependency pass read #40 open, so only the merge's own event can run the next one within the minute.
    await pause(500);
    expect(await entry(a, job.id)).toMatchObject({ kind: 'blocked', on: ['octo/app#40'] });

    // Its pull request merged on the landing branch: the issue stays open (the source never says #40 ended), the ledger says done.
    a.user().store.events.append({ type: 'job.pull_request_merged', jobId: first.id, data: { pullRequest: 'https://github.com/octo/app/pull/140', part: false } });
    expect(a.user().store.workItems.get('https://github.com/octo/app/issues/40')?.state).toBe('done');
    await a.waitForStatus(job.id, 'finished', 15_000);
    const ended = (await a.events('types=job.dependency_ended')).find((e) => e.jobId === job.id);
    expect(ended?.data).toEqual({ dependency: 'octo/app#40', url: 'https://github.com/octo/app/issues/40', state: 'ended', open: 0 });
  });

  it('a person holds a waiting job in the room, past the auto-accept of the gate; a job that is not in the room is not released', async () => {
    const a = await boot();
    const token = await a.login();
    await a.ui('/ui/api/queue-gate', { mode: 'review', autoAcceptPerHour: null }, { token });
    await a.ui('/ui/api/waiting-room/settings', { disposition: 'auto-launch', waitLabels: [], hotLabels: [], dependencyHolds: true, overrides: [] }, { token });
    const job = await a.pull({ op: 'echo' });
    const held = await a.ui<{ jobs: Job[] }>('/ui/api/waiting-room/hold', { jobIds: [job.id] }, { token });
    expect(held.status).toBe(200);
    expect(held.body.jobs[0]).toMatchObject({ accepted: false, roomHeld: true });
    await a.ui('/ui/api/queue-gate', { mode: 'auto-accept', autoAcceptPerHour: null }, { token });
    await inRoom(a, job.id, 'held');
    await pause(300);
    expect((await a.job(job.id)).status).toBe('held');

    expect((await a.ui('/ui/api/waiting-room/release', { jobIds: [job.id] }, { token })).status).toBe(200);
    await a.waitForStatus(job.id, 'finished');
    expect((await a.ui('/ui/api/waiting-room/release', { jobIds: [job.id] }, { token })).status).toBe(409);
  });
});

describe('the waiting room order (issue #3025, part 2)', () => {
  it('a person orders the room: the jobs named come first, in that order; a release takes a job out of the order', async () => {
    const a = await boot();
    const token = await a.login();
    const one = await offer(a, 41);
    const two = await offer(a, 42);
    const three = await offer(a, 43);
    await inRoom(a, three.id, 'default');
    expect((await room(a)).jobs.map((j) => j.jobId)).toEqual([one.id, two.id, three.id]);

    const r = await a.ui<{ jobs: { jobId: string }[] }>('/ui/api/waiting-room/order', { jobIds: [three.id, one.id] }, { token });
    expect(r.status).toBe(200);
    expect((await room(a)).jobs.map((j) => j.jobId)).toEqual([three.id, one.id, two.id]);
    expect((await room(a)).jobs[0]).toMatchObject({ roomRank: 0, repo: 'octo/app', number: 43 });
    const ordered = (await a.events('types=waiting_room.ordered')).at(-1);
    expect(ordered?.data).toMatchObject({ jobIds: [three.id, one.id] });

    await a.ui('/ui/api/waiting-room/release', { jobIds: [three.id] }, { token });
    await a.waitForStatus(three.id, 'finished');
    expect((await a.job(three.id)).roomRank).toBeUndefined();
    expect((await room(a)).jobs.map((j) => j.jobId)).toEqual([one.id, two.id]);

    expect((await a.ui('/ui/api/waiting-room/order', { jobIds: [three.id] }, { token })).status).toBe(409);
  });
});

describe('the wait tag on an accepted job, and the wait label on GitHub (issue #3025, part 3)', () => {
  it('a wait tag added to an accepted job that has not started puts it back in the room; the tag off lets it go', async () => {
    const a = await boot();
    const token = await a.login();
    await a.ui('/ui/api/waiting-room/settings', { disposition: 'auto-launch', waitLabels: ['hopper:wait'], hotLabels: ['hopper:hot'], dependencyHolds: true, overrides: [] }, { token });
    const busy = await a.pull({ op: 'sleep', ms: 4000 });
    await a.waitForStatus(busy.id, 'running');
    const job = await offer(a, 41);
    await waitFor(async () => (await a.job(job.id)).accepted === true, { timeoutMs: 5000 });

    await relabel(a, 41, ['hopper', 'hopper:wait']);
    await inRoom(a, job.id, 'wait-tag');
    expect(await a.job(job.id)).toMatchObject({ accepted: false });
    expect((await a.events('types=job.room_returned')).find((e) => e.jobId === job.id)?.data).toEqual({ label: 'hopper:wait' });

    await relabel(a, 41, ['hopper']);
    await a.waitForStatus(job.id, 'finished', 15_000);
  });

  it('a hold puts the wait label on the issue through the GitHub outbox, and a release takes it off', async () => {
    const a = await boot();
    const token = await a.login();
    await a.ui('/ui/api/queue-gate', { mode: 'review', autoAcceptPerHour: null }, { token });
    const job = await offer(a, 51);
    const { store } = a.user();
    store.jobs.update(job.id, { source: { ...job.source!, kind: 'github' } });
    const rows = () => store.githubOutbox.of(job.source!.source, job.source!.key).filter((r) => r.act === 'room').map((r) => r.change);

    expect((await a.ui('/ui/api/waiting-room/hold', { jobIds: [job.id] }, { token })).status).toBe(200);
    expect(rows()).toEqual([{ op: 'add_labels', labels: ['hopper:wait'] }]);
    expect((await a.ui('/ui/api/waiting-room/release', { jobIds: [job.id] }, { token })).status).toBe(200);
    expect(rows()).toEqual([{ op: 'add_labels', labels: ['hopper:wait'] }, { op: 'remove_labels', labels: ['hopper:wait'] }]);
  });
});

describe('plan step dependencies, the GitLab wait label, and priority levels (issue #3025, part 4)', () => {
  it('a plan task blocked by another issue waits blocked, with no text that says so, until the dependency pass reads it ended', async () => {
    const a = await boot();
    const token = await a.login();
    await a.ui('/ui/api/waiting-room/settings', { disposition: 'auto-launch', waitLabels: ['hopper:wait'], hotLabels: ['hopper:hot'], dependencyHolds: true, overrides: [] }, { token });
    const issue = (n: number) => ({ id: `octo/app#${n}`, repo: 'octo/app', number: n, title: `step ${n}`, url: `https://github.com/octo/app/issues/${n}` });
    const task = (n: number, dependsOn: string[]) => ({ ...issue(n), issues: [{ id: `octo/app#${n}`, url: issue(n).url, closed: false }], dependsOn });
    a.user().store.workPlans.keep({ tree: { ...issue(60), pieces: [{ ...issue(60), tasks: [task(61, []), task(62, ['octo/app#61'])] }] }, jobLinks: [], pullRequests: [] }, 'off', new Date().toISOString());

    const job = await offer(a, 62);
    expect(job.dependsOn).toEqual([{ repo: 'octo/app', number: 61, url: 'https://github.com/octo/app/issues/61', state: 'open' }]);
    await inRoom(a, job.id, 'blocked');
    a.source.endWatched('octo/app', 61, 'closed', { merged: true });
    await a.waitForStatus(job.id, 'finished', 15_000);
  });

  it('a hold and a release of a job with a GitLab issue keep the wait label in step through the outbox', async () => {
    const a = await boot();
    const token = await a.login();
    await a.ui('/ui/api/queue-gate', { mode: 'review', autoAcceptPerHour: null }, { token });
    const job = await offer(a, 71);
    const { store } = a.user();
    const key = 'https://gitlab.example/octo/app/-/issues/71';
    store.jobs.update(job.id, { source: { ...job.source!, kind: 'gitlab-account', key } });
    const rows = () => store.githubOutbox.of(job.source!.source, key).filter((r) => r.act === 'room').map((r) => r.change);

    expect((await a.ui('/ui/api/waiting-room/hold', { jobIds: [job.id] }, { token })).status).toBe(200);
    expect((await a.ui('/ui/api/waiting-room/release', { jobIds: [job.id] }, { token })).status).toBe(200);
    expect(rows()).toEqual([{ op: 'add_labels', labels: ['hopper:wait'] }, { op: 'remove_labels', labels: ['hopper:wait'] }]);
  });

  it('each job in the room shows its priority level, and the order oldest ignores priority', async () => {
    const a = await boot();
    const token = await a.login();
    const low = await a.pull({ op: 'echo' }, { key: 'https://github.com/octo/app/issues/81', repo: 'octo/app', number: 81, labels: ['hopper'], body: 'work', priority: 10 });
    const high = await a.pull({ op: 'echo' }, { key: 'https://github.com/octo/app/issues/82', repo: 'octo/app', number: 82, labels: ['hopper'], body: 'work', priority: 90 });
    await inRoom(a, high.id, 'default');
    type Levelled = { jobs: { jobId: string; level?: string }[] };
    expect((await a.api<Levelled>('GET', '/api/waiting-room')).body.jobs).toMatchObject([{ jobId: high.id, level: 'high' }, { jobId: low.id, level: 'low' }]);

    const set = await a.ui('/ui/api/waiting-room/settings', { ...(await room(a)).settings, order: 'oldest', priorityLevels: [{ name: 'urgent', min: 80 }, { name: 'later', min: 0 }] }, { token });
    expect(set.status).toBe(200);
    expect((await a.api<Levelled>('GET', '/api/waiting-room')).body.jobs).toMatchObject([{ jobId: low.id, level: 'later' }, { jobId: high.id, level: 'urgent' }]);
  });
});
