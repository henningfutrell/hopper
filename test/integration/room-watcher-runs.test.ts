// Issue #3026 part 2: the waiting room watcher's runs through the real daemon and store; the run's job runs on the scripted
// executor, whose op answers the acts a test names. With the watcher on, a new job in the room starts a short run, whose
// look-only job is accepted at once, ends, and has its acts judged and kept; a later event starts the next run. A
// wait-tagged job stays in the room. No run's job is left at work between runs. Issue #3374: an event that changes nothing
// the watcher reads starts no run and is counted as a skip; a change starts one run, with its cause.
//
// Feature: The waiting room watcher's runs
//   Scenario: a clear room is gardened with no agent; a room that needs judgment starts a run (issue #3580)
//     Given the watcher at auto-promote, with the harness "scripted"
//     When a ready job arrives alone in the room
//     Then the routine check promotes it with no run: no job labelled hopper:room-watcher, and the ready job runs and finishes
//     When a ready job and a job tagged hopper:wait of one repository are in the room together
//     Then a run starts on an event, its job labelled hopper:room-watcher is accepted by the watcher, and it ends
//     And its promotion of the ready job is applied, and of the tagged job skipped: the tagged job stays in the room
//     And every run's job has ended, each with a recorded end
//     And the jobs read and the work-item ledger leave the run's job out; the jobs read lists it when asked (issue #3580)
//     And the watcher read lists each run, newest first, with its end (part 3)
//     And each run is one supporting agent-call record of its job, with its brief and its result (issue #3319)
//     And its record keeps the default room-watcher agent route that picked its agent: no model, the job's routing (issue #3329)
import { gunzipSync } from 'node:zlib';
import { afterEach, describe, expect, it } from 'vitest';
import type { AgentCallDialogue } from '../../src/domain/agent-calls.ts';
import type { DomainEvent, Job } from '../../src/domain/types.ts';
import { ADMIN_ID, TERMINAL_STATUSES } from '../../src/domain/types.ts';
import type { RoomEntry } from '../../src/domain/waiting-room.ts';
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

/** The scripted op of each run: echo a block that promotes every job of the room it gardens. */
const lead = (room: readonly RoomEntry[]): string => JSON.stringify({
  op: 'echo', message: ['```watcher-acts', ...room.map((e) => JSON.stringify({ kind: 'promote', jobId: e.jobId, reason: 'ready, and nothing at work touches it' })), '```', 'Promoted what was ready.'].join('\n'),
});

/** A run that answers no act. */
const quiet = (): string => JSON.stringify({ op: 'echo', message: '```watcher-acts\n```\nNothing to do.' });

async function boot(o: { lead?: (room: readonly RoomEntry[]) => string } = {}): Promise<{ a: TestApp; token: string }> {
  const db = tempDbPath();
  cleanup = db.cleanup;
  t = await startTestApp({ dbPath: db.dbPath, plugins: { machines: lanes(2) }, seams: { waitingRoom: 'wait', watcherRuns: { everyMs: 100, minGapMs: 0, lead: o.lead ?? lead } } });
  return { a: t, token: await t.login() };
}

const offer = (a: TestApp, number: number, labels: string[] = ['hopper']): Promise<Job> =>
  a.pull({ op: 'echo' }, { key: `https://github.com/octo/app/issues/${number}`, repo: 'octo/app', number, labels, body: 'work' });
const runEvents = (a: TestApp, type: string): DomainEvent[] => a.user(ADMIN_ID).store.events.recent(100, [type as DomainEvent['type']]).reverse();

describe('the waiting room watcher\'s runs (issue #3026 part 2)', () => {
  it('promotes a clear job with no run; a room that needs judgment starts a run, whose acts are judged, and a wait-tagged job stays', async () => {
    const { a, token } = await boot();
    expect((await a.ui('/ui/api/waiting-room/watcher/settings', { level: 'auto-promote', overrides: [], sources: [], harness: 'scripted' }, { token })).status).toBe(200);
    // Issue #3580: a ready job alone in the room is clear: the routine check promotes it, and no agent run starts.
    const alone = await offer(a, 1);
    await a.waitForStatus(alone.id, 'finished');
    const [check] = runEvents(a, 'waiting_room.watcher_checked');
    expect(check!.data).toMatchObject({ trigger: 'event', event: 'job.queued', room: 1, promoted: 1, acts: 1, judgment: [] });
    expect((await a.api<{ acts: WatcherAct[] }>('GET', `/api/waiting-room/watcher?jobId=${alone.id}`)).body.acts)
      .toMatchObject([{ kind: 'promote', outcome: 'applied', level: 'auto-promote', reason: 'ready, and no other job of its repository is in the room or at work' }]);
    expect(runEvents(a, 'waiting_room.watcher_run_started')).toHaveLength(0);
    expect(a.user(ADMIN_ID).store.directJobs.list().filter((d) => d.labels.includes('hopper:room-watcher'))).toHaveLength(0);

    // Two jobs of one repository in the room together: each may duplicate or conflict with the other, so a run starts.
    expect((await a.ui('/ui/api/waiting-room/watcher/settings', { level: 'off', overrides: [], sources: [] }, { token })).status).toBe(200);
    const ready = await a.pull({ op: 'echo' }, { key: 'https://github.com/octo/lib/issues/2', repo: 'octo/lib', number: 2, labels: ['hopper'], body: 'work' });
    const tagged = await a.pull({ op: 'echo' }, { key: 'https://github.com/octo/lib/issues/3', repo: 'octo/lib', number: 3, labels: ['hopper', 'hopper:wait'], body: 'work' });
    await waitFor(() => (a.user(ADMIN_ID).engine.waitingRoomView().jobs.length === 2 ? true : undefined), { what: 'both jobs in the room' });
    expect((await a.ui('/ui/api/waiting-room/watcher/settings', { level: 'auto-promote', overrides: [], sources: [], harness: 'scripted' }, { token })).status).toBe(200);

    await a.waitForStatus(ready.id, 'finished');
    const [first] = await waitFor(() => { const e = runEvents(a, 'waiting_room.watcher_run_ended'); return e.length ? e : undefined; }, { what: 'the first run\'s end' });
    const [started] = runEvents(a, 'waiting_room.watcher_run_started');
    expect(started!.data).toMatchObject({ trigger: 'event', event: 'waiting_room.watcher_changed', room: 2 });
    expect(started!.data.changed).toEqual(expect.arrayContaining(['needs judgment: octo/lib#2: 1 other job(s) of its repository in the room']));
    expect(runEvents(a, 'waiting_room.watcher_checked').at(-1)!.data).toMatchObject({ promoted: 0, acts: 0, judgment: ['octo/lib#2: 1 other job(s) of its repository in the room', 'octo/lib#3: 1 other job(s) of its repository in the room'] });
    expect(first).toMatchObject({ jobId: started!.jobId, data: { outcome: 'recorded', acts: 2, dropped: 0 } });
    const runJob = await a.job(started!.jobId!);
    expect(runJob.source).toMatchObject({ source: 'direct', labels: ['direct:query', 'hopper:room-watcher'] });
    expect(runJob.priority).toBe(90);
    expect((await a.events('types=job.accepted')).find((e) => e.jobId === runJob.id)?.data).toEqual({ by: 'watcher' });
    // Issue #3580: a helper run is no job of the jobs read unless asked, and no work item.
    expect((await a.api<{ jobs: Job[] }>('GET', '/api/jobs?limit=1000')).body.jobs.map((j) => j.id)).not.toContain(runJob.id);
    expect((await a.api<{ jobs: Job[] }>('GET', '/api/jobs?limit=1000&helperRuns=include')).body.jobs.map((j) => j.id)).toContain(runJob.id);
    expect(a.user(ADMIN_ID).store.workItems.get(runJob.source!.key)).toBeUndefined();
    expect(a.user(ADMIN_ID).store.workItems.get(ready.source!.key)).toBeDefined();
    // Issue #3319: the run is one supporting agent-call record of its job, completed with its end: the brief and the result.
    // Its agent's run is a `job` record of the same job beside it (issue #3319 part 3).
    const rec = await waitFor(() => a.user(ADMIN_ID).store.agentCalls.list({ jobId: runJob.id, subsystem: 'room-watcher' }).find((r) => r.outcome !== 'started'), { what: 'the run\'s agent-call record' });
    expect(a.user(ADMIN_ID).store.agentCalls.list({ jobId: runJob.id, subsystem: 'room-watcher' })).toHaveLength(1);
    await waitFor(() => a.user(ADMIN_ID).store.agentCalls.list({ jobId: runJob.id, subsystem: 'job', class: 'job' }).find((r) => r.outcome === 'answered'), { what: 'the run\'s job record' });
    expect(rec).toMatchObject({ class: 'supporting', caller: { subsystem: 'room-watcher', actor: { kind: 'hopper' } }, scope: { jobId: runJob.id }, callee: { harness: 'scripted' }, outcome: 'answered',
      route: { caller: 'room-watcher', tier: 'strong', entry: 'room-watcher', source: 'default' } });
    expect(rec.callee.requestedModel).toBeUndefined();
    const dialogue = JSON.parse(gunzipSync(a.user(ADMIN_ID).store.agentCalls.dialogue(rec.id)!).toString('utf8')) as AgentCallDialogue;
    expect(dialogue.turns[0]!.prompt).toContain('You are the waiting room watcher of this hopper.');
    expect(dialogue.turns[0]!.parts).toEqual([{ kind: 'text', text: expect.stringContaining('Promoted what was ready.') }]);
    const trail = (await a.api<{ acts: WatcherAct[] }>('GET', `/api/waiting-room/watcher?jobId=${ready.id}`)).body.acts;
    expect(trail).toMatchObject([{ kind: 'promote', outcome: 'applied', trigger: 'event', level: 'auto-promote', reason: 'ready, and nothing at work touches it' }]);
    const skipped = (await a.api<{ acts: WatcherAct[] }>('GET', `/api/waiting-room/watcher?jobId=${tagged.id}`)).body.acts[0];
    expect(skipped).toMatchObject({ kind: 'promote', outcome: 'skipped', trigger: 'event', why: 'the watcher never promotes it: waiting room: tagged hopper:wait' });
    expect((await a.job(tagged.id)).status).toBe('held');

    // No run is left at work between runs: each started run's job ended, with its end recorded.
    await waitFor(() => (runEvents(a, 'waiting_room.watcher_run_ended').length >= runEvents(a, 'waiting_room.watcher_run_started').length ? true : undefined), { what: 'every run\'s end' });
    const runs = runEvents(a, 'waiting_room.watcher_run_started');
    for (const r of runs) expect(TERMINAL_STATUSES).toContain((await a.job(r.jobId!)).status);

    // Part 3: the watcher read carries the trail of runs, newest first, each with its end, for the room log; and its pace (issue #3580).
    const view = (await a.api<RoomWatcherView>('GET', '/api/waiting-room/watcher')).body;
    expect(view.runs).toHaveLength(runs.length);
    expect(view.runs.at(-1)).toMatchObject({ jobId: started!.jobId, trigger: 'event', event: 'waiting_room.watcher_changed', room: 2, ended: { outcome: 'recorded', acts: 2, dropped: 0 } });
    expect(view.pace).toEqual({ checks: runEvents(a, 'waiting_room.watcher_checked').length, runs: runs.length });
  });

  // Issue #3164 part 2: the run's brief names the jobs whose Signals share an entity link, so the watcher can join them.
  it('briefs the run with the related triggers of the room', async () => {
    const { a, token } = await boot();
    // Off until both jobs are in the room, so the first run sees both.
    expect((await a.ui('/ui/api/waiting-room/watcher/settings', { level: 'off', overrides: [], sources: [] }, { token })).status).toBe(200);
    const pr = 'https://github.com/octo/app/pull/9';
    const first = await a.pull({ op: 'echo' }, { key: 'https://github.com/octo/app/issues/1', repo: 'octo/app', number: 1, labels: ['hopper', 'hopper:wait'], body: 'work', linkedPulls: [{ url: pr, trusted: true }], origin: 'trusted' });
    const second = await a.pull({ op: 'echo' }, { key: 'https://github.com/octo/app/issues/2', repo: 'octo/app', number: 2, labels: ['hopper', 'hopper:wait'], body: 'work', linkedPulls: [{ url: pr, trusted: true }], origin: 'trusted' });
    expect((await a.ui('/ui/api/waiting-room/watcher/settings', { level: 'advisory', overrides: [], sources: [], harness: 'scripted' }, { token })).status).toBe(200);
    const brief = await waitFor(() => a.user(ADMIN_ID).store.directJobs.list().find((d) => d.labels.includes('hopper:room-watcher'))?.brief, { what: 'a run\'s brief' });
    expect(brief).toContain('[related triggers] 1 group(s)');
    expect(brief).toContain(JSON.stringify({ link: 'pull-request:octo/app#9', jobIds: [first.id, second.id] }));
  });

  // Issue #3374: a run starts only when what the watcher reads changed; an event that changed nothing is a skip. Issue #3580:
  // a change with nothing to judge is a routine check, with no run.
  it('starts no run on an event that changes nothing, counts it as skipped, and starts one run on a change that needs judgment, with its cause', async () => {
    const { a, token } = await boot({ lead: quiet });
    expect((await a.ui('/ui/api/waiting-room/watcher/settings', { level: 'advisory', overrides: [], sources: [], harness: 'scripted' }, { token })).status).toBe(200);
    await offer(a, 1, ['hopper', 'hopper:wait']);
    const [check] = await waitFor(() => { const e = runEvents(a, 'waiting_room.watcher_checked'); return e.length ? e : undefined; }, { what: 'the first check' });
    expect(check!.data).toMatchObject({ trigger: 'event', event: 'job.queued', room: 1, changed: ['no fingerprint of an earlier run'], promoted: 0, acts: 0, judgment: [], fingerprint: expect.any(String) });

    // The room's setting saved as it was: an event that may change the room, but changes nothing the watcher reads.
    const room = (await a.api<{ settings: object }>('GET', '/api/waiting-room')).body.settings;
    expect((await a.ui('/ui/api/waiting-room/settings', room, { token })).status).toBe(200);
    const [skip] = await waitFor(() => { const e = runEvents(a, 'waiting_room.watcher_run_skipped'); return e.length ? e : undefined; }, { what: 'a skip' });
    expect(skip!.data).toEqual({ event: 'waiting_room.changed', events: 1, fingerprint: check!.data.fingerprint });
    await new Promise((r) => setTimeout(r, 500));
    // An unchanged room: no agent run, and no second check.
    expect(runEvents(a, 'waiting_room.watcher_run_started')).toHaveLength(0);
    expect(runEvents(a, 'waiting_room.watcher_checked')).toHaveLength(1);
    expect(runEvents(a, 'waiting_room.watcher_run_skipped')).toHaveLength(1);
    expect((await a.api<RoomWatcherView>('GET', '/api/waiting-room/watcher')).body.skipped).toEqual({ sinceLastRun: 1, lastDay: 1 });

    // A new job of the same repository changes the room and needs judgment: one run, which names its cause and the change.
    await offer(a, 2, ['hopper', 'hopper:wait']);
    const started = await waitFor(() => runEvents(a, 'waiting_room.watcher_run_started')[0], { what: 'the run' });
    expect(started.data).toMatchObject({ trigger: 'event', event: 'job.queued', room: 2, changed: ['entered the room: octo/app#2', 'needs judgment: octo/app#2: 1 other job(s) of its repository in the room'] });
    expect(started.data.fingerprint).not.toBe(check!.data.fingerprint);
    await waitFor(() => runEvents(a, 'waiting_room.watcher_run_ended')[0], { what: 'the run\'s end' });
    await new Promise((r) => setTimeout(r, 500));
    expect(runEvents(a, 'waiting_room.watcher_run_started')).toHaveLength(1);
    expect((await a.api<RoomWatcherView>('GET', '/api/waiting-room/watcher')).body.skipped).toEqual({ sinceLastRun: 0, lastDay: 1 });
  });
});
