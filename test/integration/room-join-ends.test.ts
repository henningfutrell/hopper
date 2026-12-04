// Issue #3164 part 6: what a joined job does when the job it joined ends, through the real daemon. The job that holds the
// work finished: each job joined into it is done with it, and ends finished, so its source is told as for any finished
// job. The job that holds the work failed, was cancelled or was rejected: each job joined into it is unjoined, and waits in
// the room again as anything else holds it. Both are recorded.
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

async function boot(): Promise<{ a: TestApp; token: string }> {
  const db = tempDbPath();
  cleanup = db.cleanup;
  t = await startTestApp({ dbPath: db.dbPath, plugins: { machines: lanes(1) }, seams: { waitingRoom: 'wait' } });
  return { a: t, token: await t.login() };
}

type Entry = { jobId: string; kind: string; reason: string; joinedInto?: string };
const entry = async (a: TestApp, id: string): Promise<Entry | undefined> => (await a.api<{ jobs: Entry[] }>('GET', '/api/waiting-room')).body.jobs.find((j) => j.jobId === id);
const inRoom = (a: TestApp, id: string, kind: string) => waitFor(async () => (await entry(a, id))?.kind === kind, { timeoutMs: 10_000 });
const offer = (a: TestApp, number: number): Promise<Job> =>
  a.pull({ op: 'echo' }, { key: `https://github.com/octo/app/issues/${number}`, repo: 'octo/app', number, labels: ['hopper'], body: 'work' });

describe('a joined job when the job it joined ends (issue #3164 part 6)', () => {
  it('ends finished with the job it joined, and the end is recorded', async () => {
    const { a, token } = await boot();
    const into = await offer(a, 70);
    const b = await offer(a, 71);
    await inRoom(a, b.id, 'default');
    expect((await a.ui('/ui/api/waiting-room/join', { jobIds: [b.id], into: into.id }, { token })).status).toBe(200);
    await inRoom(a, b.id, 'held');

    expect((await a.ui('/ui/api/waiting-room/release', { jobIds: [into.id] }, { token })).status).toBe(200);
    await a.waitForStatus(into.id, 'finished');
    const done = await a.waitForStatus(b.id, 'finished', 10_000);
    expect(done.result).toBe(`done with job ${into.id}, which it was joined into`);
    const ended = (await a.events('types=job.room_join_ended')).find((e) => e.jobId === b.id);
    expect(ended?.data).toEqual({ into: into.id, status: 'finished', outcome: 'finished' });
  });

  it('is unjoined and waits in the room again when the job it joined was cancelled', async () => {
    const { a, token } = await boot();
    const into = await offer(a, 80);
    const b = await offer(a, 81);
    await inRoom(a, b.id, 'default');
    expect((await a.ui('/ui/api/waiting-room/join', { jobIds: [b.id], into: into.id }, { token })).status).toBe(200);
    await inRoom(a, b.id, 'held');

    expect((await a.ui(`/ui/api/jobs/${into.id}/cancel`, {}, { token })).status).toBe(200);
    await inRoom(a, b.id, 'default');
    expect((await entry(a, b.id))?.joinedInto).toBeUndefined();
    const ended = (await a.events('types=job.room_join_ended')).find((e) => e.jobId === b.id);
    expect(ended?.data).toEqual({ into: into.id, status: 'cancelled', outcome: 'unjoined' });
  });
});
