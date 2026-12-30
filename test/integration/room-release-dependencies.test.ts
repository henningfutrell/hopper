// Issue #3555 through the real daemon: accepting a job (the Queue view's accept, `hopper job accept`) or releasing it from
// the waiting room ends its acceptance hold only. With a dependency still open, the job stays held on it, and its hold
// reason names it; when the dependency ends by a merged change, the job starts by itself. A dependency closed with no merged
// change does not count as met: the job is flagged for a person, and a person's release overrides it.
import { afterEach, describe, expect, it } from 'vitest';
import type { Job } from '../../src/domain/types.ts';
import { lanes, startTestApp, tempDbPath, type TestApp } from '../support/app.ts';
import { waitFor } from '../support/wait.ts';

let t: TestApp | undefined;
let cleanup: (() => void) | undefined;
afterEach(async () => {
  await t?.stop();
  t = undefined;
  cleanup?.();
});

/** The daemon with its gate on review, as when a person accepts each job. */
async function boot(): Promise<{ a: TestApp; token: string }> {
  const db = tempDbPath();
  cleanup = db.cleanup;
  t = await startTestApp({ dbPath: db.dbPath, plugins: { machines: lanes(1) }, seams: { waitingRoom: 'wait' } });
  const token = await t.login();
  await t.ui('/ui/api/queue-gate', { mode: 'review', autoAcceptPerHour: null }, { token });
  return { a: t, token };
}

const pause = (ms: number) => new Promise((r) => setTimeout(r, ms));
type Entry = { jobId: string; kind: string; reason: string; on: string[] };
const entry = async (a: TestApp, id: string): Promise<Entry | undefined> => (await a.api<{ jobs: Entry[] }>('GET', '/api/waiting-room')).body.jobs.find((j) => j.jobId === id);
const offer = (a: TestApp, number: number, body: string): Promise<Job> =>
  a.pull({ op: 'echo' }, { key: `https://github.com/octo/app/issues/${number}`, repo: 'octo/app', number, labels: ['hopper'], body });
const accept = (a: TestApp, token: string, id: string) => a.ui<{ jobs: Job[] }>('/ui/api/queue/order', { jobIds: [id] }, { token });

describe('accepting a job with dependencies (issue #3555)', () => {
  it('an open dependency keeps the accepted job held on it, and the job starts by itself once a merged change closes it', async () => {
    const { a, token } = await boot();
    const job = await offer(a, 31, 'The second step.\n\nDepends on #30');
    const r = await accept(a, token, job.id);
    expect(r.status).toBe(200);
    expect(r.body.jobs[0]).toMatchObject({ accepted: false, roomReleased: 'login code', roomReason: 'waiting room: blocked on octo/app#30; released by login code, it goes on when they end' });
    await waitFor(async () => (await a.job(job.id)).holdReason?.includes('blocked on octo/app#30') === true, { what: 'the dependency in its hold reason', timeoutMs: 5000 });
    expect(await entry(a, job.id)).toMatchObject({ kind: 'blocked', on: ['octo/app#30'] });
    await pause(300);
    expect((await a.job(job.id)).status).toBe('held');

    a.source.endWatched('octo/app', 30, 'closed', { merged: true });
    await a.waitForStatus(job.id, 'finished', 15_000);
    const released = (await a.events('types=job.room_released')).filter((e) => e.jobId === job.id);
    expect(released.map((e) => e.data)).toEqual([{ by: 'login code', reason: 'waiting room: blocked on octo/app#30; released by login code, it goes on when they end', dependenciesEnded: true }]);
    expect((await a.events('types=job.accepted')).find((e) => e.jobId === job.id)?.data).toEqual({ by: 'user' });
  });

  it('a release from the waiting room keeps an open dependency too, and says what still holds it', async () => {
    const { a, token } = await boot();
    const job = await offer(a, 33, 'Depends on #32');
    const r = await a.ui<{ jobs: Job[] }>('/ui/api/waiting-room/release', { jobIds: [job.id] }, { token });
    expect(r.body.jobs[0]).toMatchObject({ accepted: false, roomReleased: 'login code' });
    const event = (await a.events('types=job.room_released')).find((e) => e.jobId === job.id);
    expect(event?.data).toMatchObject({ blockedOn: ['octo/app#32'] });
    a.source.endWatched('octo/app', 32, 'merged');
    await a.waitForStatus(job.id, 'finished', 15_000);
  });

  it('a met dependency holds nothing: the accepted job starts at once', async () => {
    const { a, token } = await boot();
    const job = await offer(a, 35, 'Depends on #34');
    a.source.endWatched('octo/app', 34, 'closed', { merged: true });
    await waitFor(async () => (await a.job(job.id)).dependsOn?.[0]?.state === 'ended', { what: 'the dependency read ended', timeoutMs: 15_000 });
    expect((await accept(a, token, job.id)).body.jobs[0]).toMatchObject({ accepted: true });
    await a.waitForStatus(job.id, 'finished');
  });

  it('a dependency closed with no merged change is not met: the job is flagged, and a person\'s release overrides it', async () => {
    const { a, token } = await boot();
    const job = await offer(a, 37, 'Depends on #36');
    a.source.endWatched('octo/app', 36, 'closed');
    await waitFor(async () => (await entry(a, job.id))?.kind === 'flagged', { what: 'the job flagged', timeoutMs: 15_000 });
    expect(await entry(a, job.id)).toMatchObject({ on: ['octo/app#36'], reason: 'waiting room: flagged for a person: octo/app#36 closed with no merged change; release it to go on without it' });
    const ended = (await a.events('types=job.dependency_ended')).find((e) => e.jobId === job.id);
    expect(ended?.data).toEqual({ dependency: 'octo/app#36', url: 'https://github.com/octo/app/issues/36', state: 'unmerged', open: 0 });
    await pause(300);
    expect((await a.job(job.id)).status).toBe('held');

    expect((await a.ui('/ui/api/waiting-room/release', { jobIds: [job.id] }, { token })).status).toBe(200);
    await a.waitForStatus(job.id, 'finished');
    expect((await a.job(job.id)).dependsOn).toEqual([{ repo: 'octo/app', number: 36, url: 'https://github.com/octo/app/issues/36', state: 'unmerged', overriddenBy: 'login code' }]);
  });
});
