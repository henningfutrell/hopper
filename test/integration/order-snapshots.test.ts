// Issue #3374 part 2: the room's ordering snapshots through the real daemon and store. The waiting room watcher's check keeps
// a snapshot of the room's order each time the room's context changed, watcher on or off, and only then.
//
// Feature: Ordering snapshots
//   Scenario: a snapshot only on a change of context, with each job's place and reasons, and the history
//     Given the waiting room's disposition "wait" and the watcher off
//     When a job arrives in the room
//     Then the check keeps a snapshot with the job at place 1, held by the default, and the reasons for its place
//     When the check runs again with the room unchanged
//     Then no snapshot is kept
//     When a second job arrives and a person orders it first
//     Then a new snapshot names the cause, what changed, and each job's place before
//     And the history and one job's places across it read the same, newest first
//     And an unknown version is 404
import { afterEach, describe, expect, it } from 'vitest';
import type { JobPlaceAt, OrderSnapshot, OrderSnapshotHead } from '../../src/domain/room-order.ts';
import type { Job } from '../../src/domain/types.ts';
import { ADMIN_ID } from '../../src/domain/types.ts';
import { lanes, startTestApp, tempDbPath, type TestApp } from '../support/app.ts';
import { waitFor } from '../support/wait.ts';

let t: TestApp | undefined;
let cleanup: (() => void) | undefined;
afterEach(async () => {
  await t?.stop();
  t = undefined;
  cleanup?.();
});

const offer = (a: TestApp, number: number): Promise<Job> =>
  a.pull({ op: 'echo' }, { key: `https://github.com/octo/app/issues/${number}`, repo: 'octo/app', number, labels: ['hopper'], body: 'work' });

describe('ordering snapshots (issue #3374 part 2)', () => {
  it('keeps a snapshot only when the room changed, with each job\'s place, its reasons and the history', async () => {
    const db = tempDbPath();
    cleanup = db.cleanup;
    // A long period: the test runs each check itself.
    t = await startTestApp({ dbPath: db.dbPath, plugins: { machines: lanes(1) }, seams: { waitingRoom: 'wait', watcherRuns: { everyMs: 3_600_000, minGapMs: 0 } } });
    const a = t, token = await a.login();
    const runs = a.user(ADMIN_ID).watcherRuns!;
    const snaps = () => a.user(ADMIN_ID).store.orderSnapshots;
    expect((await a.ui('/ui/api/waiting-room/watcher/settings', { level: 'off', overrides: [], sources: [] }, { token })).status).toBe(200);
    // The check at start keeps the empty room as snapshot 1.
    await runs.check();
    expect(snaps().latest()).toMatchObject({ version: 1, jobs: [], changed: ['the first snapshot'] });

    const one = await offer(a, 1);
    await waitFor(async () => { await runs.check(); return snaps().latest()!.version === 2 ? true : undefined; }, { what: 'the snapshot of the first job' });
    const first = (await a.api<{ snapshot: OrderSnapshot }>('GET', '/api/waiting-room/order-snapshots/latest')).body.snapshot;
    expect(first).toMatchObject({ version: 2, order: 'priority', cause: { event: 'job.queued', jobId: one.id }, changed: ['entered the room: octo/app#1'], jobs: [{ jobId: one.id, position: 1, repo: 'octo/app', number: 1, kind: 'default' }] });
    expect(first.jobs[0]!.reasons.map((r) => r.code)).toEqual(['priority', 'age', 'default']);

    await runs.check();
    await runs.check();
    expect(snaps().latest()!.version).toBe(2);

    const two = await offer(a, 2);
    await waitFor(() => (a.user(ADMIN_ID).engine.waitingRoomView().jobs.length === 2 ? true : undefined), { what: 'both jobs in the room' });
    expect((await a.ui('/ui/api/waiting-room/order', { jobIds: [two.id] }, { token })).status).toBe(200);
    await runs.check();
    const second = snaps().latest()!;
    expect(second).toMatchObject({ version: 3, cause: { event: 'waiting_room.ordered' } });
    expect(second.changed).toEqual(expect.arrayContaining(['entered the room: octo/app#2']));
    expect(second.jobs.map((p) => [p.jobId, p.position, p.from])).toEqual([[two.id, 1, undefined], [one.id, 2, 1]]);
    expect(second.jobs[0]!.reasons[0]).toEqual({ code: 'room-order', text: 'placed 1 in the room order' });
    await runs.check();
    expect(snaps().latest()!.version).toBe(3);

    const history = (await a.api<{ snapshots: OrderSnapshotHead[]; places: JobPlaceAt[] }>('GET', `/api/waiting-room/order-snapshots?jobId=${one.id}`)).body;
    expect(history.snapshots.map((s) => [s.version, s.jobs])).toEqual([[3, 2], [2, 1], [1, 0]]);
    expect(history.places.map((p) => [p.version, p.place?.position])).toEqual([[3, 2], [2, 1], [1, undefined]]);
    expect((await a.api<{ snapshot: OrderSnapshot }>('GET', '/api/waiting-room/order-snapshots/2')).body.snapshot.version).toBe(2);
    expect((await a.api('GET', '/api/waiting-room/order-snapshots/9')).status).toBe(404);
    expect((await a.api('GET', '/api/waiting-room/order-snapshots?limit=0')).status).toBe(400);
  });
});
