// Issue #3177 part 6: a conductor's own memory store, isolated on the memory plane (issue #3174), through the real daemon and
// store; a turn's job runs on the scripted executor. A test's minute is 40 ms, and the heartbeat is long, so only a person
// wakes a conductor here.
//
// Feature: a conductor's isolated memory
//   Scenario: a conductor learns into its own store, and only its own turns are told it
//     Given two conductors that are on, "release" with memory on and "ops" with memory off
//     When a turn of each answers with a memory line
//     Then "release" keeps a staged entry in its own store, and "ops" keeps none
//     And no repository's memory holds the entry
//     When a person approves the entry and wakes both conductors
//     Then the next turn of "release" is told the entry, recorded as offered on its job
//     And the turn of "ops" is not told it
import { afterEach, describe, expect, it } from 'vitest';
import { conductorMemoryKey } from '../../src/domain/conductor-memory.ts';
import type { Conductor } from '../../src/domain/conductors.ts';
import type { DomainEvent } from '../../src/domain/types.ts';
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

const NOTE = 'The release checklist lives in the release issue.';
// The first turn of each conductor writes a memory line; a later turn only reports.
const lead = (c: Conductor): string => JSON.stringify({ op: 'echo', message: c.lastTurn ? 'Nothing needs doing.' : `Saw the release.\nHOPPER_MEMORY convention: ${NOTE}` });
const body = { role: 'release readiness', goal: 'Keep the release ready.', enabled: true, heartbeatMinutes: 600, wakeGapMinutes: 1, wakeOn: [], wakeOnEvent: true, harness: 'scripted' };
const events = (a: TestApp, type: string): DomainEvent[] => a.user(ADMIN_ID).store.events.recent(200, [type as DomainEvent['type']]).reverse();

describe('a conductor\'s isolated memory (issue #3177 part 6)', () => {
  it('learns into its own store, and only its own turns are told the entries', async () => {
    const db = tempDbPath();
    cleanup = db.cleanup;
    t = await startTestApp({ dbPath: db.dbPath, plugins: { machines: lanes(2) }, seams: { conductorRuns: { everyMs: 50, minuteMs: 40, lead } } });
    const a = t, token = await a.login(), store = a.user(ADMIN_ID).store;
    const briefOf = (jobId: string | undefined): string => store.directJobs.list().find((d) => store.jobs.getBySourceKey(`direct:${d.id}`)?.id === jobId)!.brief;
    const turnsOf = (id: string): DomainEvent[] => events(a, 'conductor.turn_started').filter((e) => e.data.conductorId === id);
    const endedOf = (id: string): DomainEvent[] => events(a, 'conductor.turn_ended').filter((e) => e.data.conductorId === id);

    const release = (await a.ui('/ui/api/conductors', { ...body, name: 'release' }, { token })).body as Conductor;
    const ops = (await a.ui('/ui/api/conductors', { ...body, name: 'ops', memory: false }, { token })).body as Conductor;
    expect(release).toMatchObject({ name: 'release' });
    expect(ops).toMatchObject({ name: 'ops', memory: false });

    for (const c of [release, ops]) expect((await a.ui(`/ui/api/conductors/${c.id}/wake`, {}, { token })).status).toBe(200);
    await waitFor(() => endedOf(release.id)[0] && endedOf(ops.id)[0], { what: 'the first turns\' ends' });

    // Learned into its own store only: staged, as any job's entry is, and never into a repository's.
    const kept = store.memoryEntries.list(conductorMemoryKey(release.id));
    expect(kept).toEqual([expect.objectContaining({ kind: 'convention', text: NOTE, state: 'proposed', trust: 'job', sourceJobId: turnsOf(release.id)[0]!.jobId })]);
    expect(store.memoryEntries.list(conductorMemoryKey(ops.id))).toEqual([]);
    expect(store.memoryEntries.list().map((e) => [e.repo, e.store])).toEqual([[undefined, conductorMemoryKey(release.id)]]);
    // The first turn was told how to keep an entry, and that its store is its own.
    expect(briefOf(turnsOf(release.id)[0]!.jobId)).toContain('[hopper conductor memory]');
    expect(briefOf(turnsOf(ops.id)[0]!.jobId)).not.toContain('[hopper conductor memory]');

    expect((await a.ui('/ui/api/repo-memory', { action: 'approve', id: kept[0]!.id }, { token })).status).toBe(200);
    for (const c of [release, ops]) expect((await a.ui(`/ui/api/conductors/${c.id}/wake`, {}, { token })).status).toBe(200);
    await waitFor(() => turnsOf(release.id)[1] && turnsOf(ops.id)[1], { what: 'the second turns' });

    const second = turnsOf(release.id)[1]!.jobId!;
    expect(briefOf(second)).toContain(NOTE);
    expect(events(a, 'job.memory_offered').filter((e) => e.jobId === second)).toEqual([
      expect.objectContaining({ data: { conductor: release.id, stores: [conductorMemoryKey(release.id), 'global'], entries: [kept[0]!.id], left: 0 } }),
    ]);
    expect(briefOf(turnsOf(ops.id)[1]!.jobId)).not.toContain(NOTE);
    // The memory lines are for the store, not for the trail.
    expect(endedOf(release.id)[0]!.data.report).toBe('Saw the release.');
  });
});
