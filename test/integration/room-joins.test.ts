// Issue #3164 part 5: a person joins related jobs in the waiting room into one work item, through the real daemon. The
// joined jobs wait held, joined into the job that holds the work; a person's unjoin puts each back in the room as it was.
// Both are recorded. No chains: a job joins only a job that is not itself joined, and a job others joined into stays put.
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
const inRoom = (a: TestApp, id: string, kind: string) => waitFor(async () => (await entry(a, id))?.kind === kind, { timeoutMs: 5000 });
const offer = (a: TestApp, number: number): Promise<Job> =>
  a.pull({ op: 'echo' }, { key: `https://github.com/octo/app/issues/${number}`, repo: 'octo/app', number, labels: ['hopper'], body: 'work' });

describe('a person joins related jobs in the waiting room (issue #3164 part 5)', () => {
  it('joins jobs into another job, held there, and unjoins them back into the room; both are recorded', async () => {
    const { a, token } = await boot();
    const into = await offer(a, 50);
    const b = await offer(a, 51);
    const c = await offer(a, 52);
    await inRoom(a, c.id, 'default');

    const r = await a.ui<{ jobs: Job[] }>('/ui/api/waiting-room/join', { jobIds: [b.id, c.id], into: into.id, reason: 'the same incident' }, { token });
    expect(r.status).toBe(200);
    expect(r.body.jobs.map((j) => j.id)).toEqual([b.id, c.id]);
    await inRoom(a, b.id, 'held');
    const joined = (await a.events('types=job.room_joined')).filter((e) => e.jobId === b.id || e.jobId === c.id);
    expect(joined).toHaveLength(2);
    const by = (joined[0]!.data as { by: string }).by;
    expect(joined[0]!.data).toEqual({ by, into: into.id, reason: 'the same incident' });
    expect(await entry(a, b.id)).toMatchObject({ kind: 'held', joinedInto: into.id, reason: `waiting room: joined into job ${into.id} by ${by}: the same incident` });
    expect(await entry(a, into.id)).toMatchObject({ kind: 'default' });
    expect((await entry(a, into.id))?.joinedInto).toBeUndefined();

    const u = await a.ui<{ jobs: Job[] }>('/ui/api/waiting-room/unjoin', { jobIds: [b.id] }, { token });
    expect(u.status).toBe(200);
    await inRoom(a, b.id, 'default');
    expect((await entry(a, b.id))?.joinedInto).toBeUndefined();
    expect((await a.events('types=job.room_unjoined')).find((e) => e.jobId === b.id)?.data).toEqual({ by, into: into.id });
    expect(await entry(a, c.id)).toMatchObject({ kind: 'held', joinedInto: into.id });
  });

  it('refuses a join of a job into itself, a chain, a job not in the room, and an unjoin of a job not joined', async () => {
    const { a, token } = await boot();
    const into = await offer(a, 60);
    const b = await offer(a, 61);
    const d = await offer(a, 62);
    await inRoom(a, d.id, 'default');
    const join = (body: Record<string, unknown>) => a.ui('/ui/api/waiting-room/join', body, { token });

    expect((await join({ jobIds: [into.id], into: into.id })).status).toBe(400);
    expect((await join({ jobIds: [b.id], into: 'no-such-job' })).status).toBe(404);
    expect((await join({ jobIds: [b.id], into: into.id })).status).toBe(200);
    await inRoom(a, b.id, 'held');
    // b is joined: nothing joins into it, and into, which b joined, joins nothing.
    const intoJoined = await join({ jobIds: [d.id], into: b.id });
    expect(intoJoined.status).toBe(409);
    expect(JSON.stringify(intoJoined.body)).toContain(`job ${b.id} is joined into another job`);
    const holdsJoined = await join({ jobIds: [into.id], into: d.id });
    expect(holdsJoined.status).toBe(409);
    expect(JSON.stringify(holdsJoined.body)).toContain('other jobs are joined into it');
    // A refused join changes nothing.
    expect(await entry(a, d.id)).toMatchObject({ kind: 'default' });

    expect((await a.ui('/ui/api/waiting-room/unjoin', { jobIds: [d.id] }, { token })).status).toBe(409);
    // A person's release of a joined job ends its join, as for any hold.
    expect((await a.ui('/ui/api/waiting-room/release', { jobIds: [b.id] }, { token })).status).toBe(200);
    await a.waitForStatus(b.id, 'finished');
    expect((await join({ jobIds: [d.id], into: b.id })).status).toBe(409);
  });
});
