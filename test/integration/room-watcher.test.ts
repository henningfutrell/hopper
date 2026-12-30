// Issue #3026: the waiting room watcher through the real daemon. A run sends its acts; the hopper judges each against the
// autonomy level and the room: advisory only suggests, auto-promote releases a ready job but leaves a wait-tagged or flagged
// one in the room, auto-reorder also links dependencies (a chain held until the earlier issue ends) and orders the room. A
// person confirms or undoes an act. Every act is kept in the watcher trail; the setting saves and reads back whole. Each job of
// the room carries the newest act that names it (part 3).
import { afterEach, describe, expect, it } from 'vitest';
import type { Job } from '../../src/domain/types.ts';
import type { RoomWatcherView, WatcherAct } from '../../src/domain/room-watcher.ts';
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

const pause = (ms: number) => new Promise((r) => setTimeout(r, ms));
type Room = { jobs: { jobId: string; kind: string; reason: string; on: string[]; roomRank?: number; lastAct?: WatcherAct }[] };
const entry = async (a: TestApp, id: string) => (await a.api<Room>('GET', '/api/waiting-room')).body.jobs.find((j) => j.jobId === id);
const inRoom = (a: TestApp, id: string, kind: string) => waitFor(async () => (await entry(a, id))?.kind === kind, { timeoutMs: 5000 });
const offer = (a: TestApp, number: number, o: { labels?: string[]; body?: string } = {}): Promise<Job> =>
  a.pull({ op: 'echo' }, { key: `https://github.com/octo/app/issues/${number}`, repo: 'octo/app', number, labels: o.labels ?? ['hopper'], body: o.body ?? 'work' });

const WATCHER = { overrides: [], sources: [] };
const setLevel = (a: TestApp, token: string, level: string) => a.ui('/ui/api/waiting-room/watcher/settings', { level, ...WATCHER }, { token });
const run = async (a: TestApp, token: string, acts: object[], trigger = 'sweep') => {
  const r = await a.ui<{ acts: WatcherAct[] }>('/ui/api/waiting-room/watcher/runs', { trigger, acts }, { token });
  expect(r.status).toBe(200);
  return r.body.acts;
};

describe('the waiting room watcher (issue #3026)', () => {
  it('advisory only suggests: the job stays in the room until a person confirms the promotion', async () => {
    const { a, token } = await boot();
    expect((await setLevel(a, token, 'advisory')).status).toBe(200);
    const job = await offer(a, 1);
    await inRoom(a, job.id, 'default');
    const [act] = await run(a, token, [{ kind: 'promote', jobId: job.id, reason: 'ready and touches nothing running' }], 'event');
    expect(act).toMatchObject({ kind: 'promote', outcome: 'suggested', why: 'advisory only suggests it', level: 'advisory', trigger: 'event' });
    await pause(300);
    expect((await a.job(job.id)).status).toBe('held');
    // Part 3: the room's row carries the newest act that names its job, so the UI and `hopper waiting` show it.
    expect((await entry(a, job.id))?.lastAct).toMatchObject({ id: act!.id, kind: 'promote', outcome: 'suggested' });

    const confirmed = await a.ui<WatcherAct>(`/ui/api/waiting-room/watcher/acts/${act!.id}/confirm`, {}, { token });
    expect(confirmed.status).toBe(200);
    expect(confirmed.body.settled).toMatchObject({ how: 'confirmed' });
    await a.waitForStatus(job.id, 'finished');
    expect((await a.events('types=job.accepted')).find((e) => e.jobId === job.id)?.data).toEqual({ by: 'watcher' });
    expect((await a.ui(`/ui/api/waiting-room/watcher/acts/${act!.id}/undo`, {}, { token })).status).toBe(409);
  });

  it('auto-promote releases a ready job, leaves a wait-tagged job and a flagged job in the room, and suggests a reorder', async () => {
    const { a, token } = await boot();
    expect((await setLevel(a, token, 'auto-promote')).status).toBe(200);
    const tagged = await offer(a, 2, { labels: ['hopper', 'hopper:wait'] });
    const thin = await offer(a, 3);
    await inRoom(a, tagged.id, 'wait-tag');
    await inRoom(a, thin.id, 'default');
    const acts = await run(a, token, [
      { kind: 'promote', jobId: tagged.id, reason: 'looks ready' },
      { kind: 'flag', jobId: thin.id, reason: 'the issue names no acceptance' },
      { kind: 'promote', jobId: thin.id, reason: 'looks ready' },
      { kind: 'reorder', jobIds: [thin.id, tagged.id], reason: 'smallest first' },
    ]);
    expect(acts.map((x) => x.outcome)).toEqual(['skipped', 'applied', 'skipped', 'suggested']);
    expect(acts[0]!.why).toBe('the watcher never promotes it: waiting room: tagged hopper:wait');
    await inRoom(a, thin.id, 'flagged');
    expect((await entry(a, thin.id))?.reason).toBe('waiting room: flagged for a person by the watcher: the issue names no acceptance');

    const ready = await offer(a, 4);
    await inRoom(a, ready.id, 'default');
    const [promoted] = await run(a, token, [{ kind: 'promote', jobId: ready.id, reason: 'ready' }]);
    expect(promoted?.outcome).toBe('applied');
    await a.waitForStatus(ready.id, 'finished');
    await pause(300);
    expect((await a.job(tagged.id)).status).toBe('held');
    expect((await a.job(thin.id)).status).toBe('held');

    // A person undoes the flag: the job waits by the default again.
    expect((await a.ui(`/ui/api/waiting-room/watcher/acts/${acts[1]!.id}/undo`, {}, { token })).status).toBe(200);
    await inRoom(a, thin.id, 'default');
  });

  it('auto-reorder links a chain and orders the room: the later issue waits blocked until the earlier one ends', async () => {
    const { a, token } = await boot();
    await setLevel(a, token, 'auto-reorder');
    const first = await offer(a, 19);
    const second = await offer(a, 20);
    await inRoom(a, second.id, 'default');
    const acts = await run(a, token, [
      { kind: 'link', jobId: second.id, dependency: 'octo/app#19', reason: 'it builds on the events #19 adds' },
      { kind: 'reorder', jobIds: [first.id, second.id], reason: 'the chain in order' },
      { kind: 'link', jobId: second.id, dependency: 'octo/app#19', reason: 'again' },
    ]);
    expect(acts.map((x) => x.outcome)).toEqual(['applied', 'applied', 'skipped']);
    expect(acts[2]!.why).toBe('it depends on octo/app#19 already');
    await inRoom(a, second.id, 'blocked');
    expect((await entry(a, second.id))?.on).toEqual(['octo/app#19']);
    expect((await entry(a, first.id))?.roomRank).toBe(0);
    expect((await a.job(second.id)).dependsOn).toEqual([{ repo: 'octo/app', number: 19, url: 'https://github.com/octo/app/issues/19', state: 'open', by: 'watcher' }]);

    const trail = (await a.api<RoomWatcherView>('GET', `/api/waiting-room/watcher?jobId=${second.id}`)).body.acts;
    expect(trail.map((x) => x.kind).sort()).toEqual(['link', 'link', 'reorder']);
    const settled = (await a.events('types=waiting_room.watcher_acted')).filter((e) => e.jobId === second.id);
    expect(settled[0]?.data).toMatchObject({ kind: 'link', outcome: 'applied', trigger: 'sweep', level: 'auto-reorder', dependency: 'octo/app#19' });

    a.source.endWatched('octo/app', 19, 'closed', { merged: true });
    await inRoom(a, second.id, 'default');

    // Undoing the reorder puts back the room order it replaced: none.
    expect((await a.ui(`/ui/api/waiting-room/watcher/acts/${acts[1]!.id}/undo`, {}, { token })).status).toBe(200);
    expect((await entry(a, first.id))?.roomRank).toBeUndefined();
  });

  // Issue #3164 part 2: related triggers converge into one work item: the joined job waits held, it never runs as a
  // disconnected job, until a person releases it or undoes the join.
  it('joins a related job into another: suggested below auto-reorder, applied at it, and undone by a person', async () => {
    const { a, token } = await boot();
    const into = await offer(a, 40);
    const joined = await offer(a, 41);
    await inRoom(a, joined.id, 'default');
    const [suggested] = await run(a, token, [{ kind: 'join', jobId: joined.id, into: into.id, reason: 'the same incident' }]);
    expect(suggested).toMatchObject({ kind: 'join', into: into.id, outcome: 'suggested', why: 'auto-promote only suggests it' });

    await setLevel(a, token, 'auto-reorder');
    const acts = await run(a, token, [
      { kind: 'join', jobId: joined.id, into: into.id, reason: 'the same incident' },
      { kind: 'join', jobId: into.id, into: 'no-such-job', reason: 'r' },
      { kind: 'join', jobId: into.id, into: joined.id, reason: 'r' },
    ]);
    expect(acts.map((x) => x.outcome)).toEqual(['applied', 'skipped', 'skipped']);
    expect(acts[1]!.why).toBe('the job it joins is not in the waiting room or at work');
    expect(acts[2]!.why).toBe(`job ${joined.id} is joined into another job`);
    await inRoom(a, joined.id, 'held');
    expect((await entry(a, joined.id))?.reason).toBe(`waiting room: joined into job ${into.id} by the watcher: the same incident`);
    const acted = (await a.events('types=waiting_room.watcher_acted')).filter((e) => e.jobId === joined.id).at(-1);
    expect(acted?.data).toMatchObject({ kind: 'join', outcome: 'applied', into: into.id });
    // The watcher never promotes a joined job.
    const [promote] = await run(a, token, [{ kind: 'promote', jobId: joined.id, reason: 'ready' }]);
    expect(promote?.outcome).toBe('skipped');

    expect((await a.ui(`/ui/api/waiting-room/watcher/acts/${acts[0]!.id}/undo`, {}, { token })).status).toBe(200);
    await inRoom(a, joined.id, 'default');
    expect((await a.ui('/ui/api/waiting-room/watcher/runs', { trigger: 'sweep', acts: [{ kind: 'join', jobId: 'x', into: 'x', reason: 'r' }] }, { token })).status).toBe(400);
  });

  it('skips an act on a job of a source it does not garden; a suggestion is dropped by its undo; a skipped act has no answer', async () => {
    const { a, token } = await boot();
    expect((await a.ui('/ui/api/waiting-room/watcher/settings', { level: 'auto-promote', ...WATCHER, sources: ['gitlab'] }, { token })).status).toBe(200);
    const job = await offer(a, 5);
    await inRoom(a, job.id, 'default');
    const [skipped] = await run(a, token, [{ kind: 'promote', jobId: job.id, reason: 'ready' }]);
    expect(skipped).toMatchObject({ outcome: 'skipped', why: 'the watcher does not garden its source' });

    await setLevel(a, token, 'advisory');
    const [suggested] = await run(a, token, [{ kind: 'promote', jobId: job.id, reason: 'ready' }]);
    expect((await a.ui(`/ui/api/waiting-room/watcher/acts/${suggested!.id}/undo`, {}, { token })).body).toMatchObject({ settled: { how: 'undone' } });
    expect((await a.ui(`/ui/api/waiting-room/watcher/acts/${skipped!.id}/confirm`, {}, { token })).status).toBe(409);
    expect((await a.ui('/ui/api/waiting-room/watcher/acts/nope/confirm', {}, { token })).status).toBe(404);
  });

  it('keeps the whole setting, and refuses a bad one or a malformed act', async () => {
    const { a, token } = await boot();
    const view = (await a.api<RoomWatcherView>('GET', '/api/waiting-room/watcher')).body;
    expect(view.settings).toEqual({ level: 'auto-promote', overrides: [], sources: [] });
    const full = { level: 'auto-promote', overrides: [{ scope: 'repo', name: 'octo/app', level: 'off' }], sources: ['github'], harness: 'claude', model: 'claude-haiku-5-5', quietHours: { from: '22:00', to: '06:00' } };
    expect((await a.ui('/ui/api/waiting-room/watcher/settings', full, { token })).status).toBe(200);
    expect((await a.api<RoomWatcherView>('GET', '/api/waiting-room/watcher')).body.settings).toEqual(full);
    expect((await a.events('types=waiting_room.watcher_changed')).at(-1)?.data).toMatchObject({ level: 'auto-promote', overrides: 1, sources: 1, quietHours: true });
    expect((await a.ui('/ui/api/waiting-room/watcher/settings', { ...full, quietHours: { from: '22:00', to: '22:00' } }, { token })).status).toBe(400);
    // Issue #3374: no timer, so no setting of one.
    expect((await a.ui('/ui/api/waiting-room/watcher/settings', { ...full, sweepMinutes: 5 }, { token })).status).toBe(400);
    expect((await a.ui('/ui/api/waiting-room/watcher/runs', { trigger: 'sweep', acts: [{ kind: 'link', jobId: 'x', reason: 'r' }] }, { token })).status).toBe(400);
  });
});
