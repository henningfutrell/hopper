// Issue #3328: a waiting room watcher run on a pane (the herdr-claude executor, over the fake herdr) has its answer read
// from its agent session as its run ends, never from the pane's screen, which loses the block's fence and wraps its lines.
// Real daemon and store, as token-ledger.test.ts.
//
// Feature: The watcher's answer from its agent session
//   Scenario: the session's block promotes a job in the room; the pane shows only prose
//     Given the watcher at auto-promote, on the herdr-claude harness, a ready job in the room, and a wait-tagged job of its repository (so a run starts, issue #3580)
//     When a run ends whose session's final answer holds a watcher-acts block that promotes the job
//     Then the run's end is recorded with one act, and the trail keeps the promotion as applied
//     And the job leaves the waiting room and runs
import { homedir } from 'node:os';
import { gzipSync } from 'node:zlib';
import { afterEach, describe, expect, it } from 'vitest';
import type { CheckpointCapture, DomainEvent, Job } from '../../src/domain/types.ts';
import { ADMIN_ID } from '../../src/domain/types.ts';
import type { WatcherAct } from '../../src/domain/room-watcher.ts';
import { createFakeHerdrClient } from '../../src/executors/herdr/index.ts';
import { startTestApp, tempDbPath, type TestApp } from '../support/app.ts';
import { waitFor } from '../support/wait.ts';

let t: TestApp | undefined;
let cleanup: (() => void) | undefined;
afterEach(async () => {
  await t?.stop();
  t = undefined;
  cleanup?.();
});

const EXECUTORS = [{ name: 'test', plugin: 'test' }, { name: 'herdr-claude', plugin: 'herdr-claude', options: { pollMs: 10, idleNudgeMs: 5000, promptSteadyMs: 100 } }];
/** What the pane shows: prose only, as a screen that lost the block would. */
const DONE = { output: ['● Promoted what was ready.', '  HOPPER_DONE'] };
const REASON = 'ready, and nothing at work touches its module';

/** A session file whose final answer starts with a block that promotes `jobId`, after a tool call. */
const sessionOf = (jobId: string): string => [
  JSON.stringify({ type: 'user', message: { content: 'garden the room' } }),
  JSON.stringify({ type: 'assistant', message: { id: 'm1', content: [{ type: 'tool_use', id: 't1', name: 'Bash', input: { command: 'sh "$HOPPER_GH" pr list' } }] } }),
  JSON.stringify({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 't1', content: 'no pull requests' }] } }),
  JSON.stringify({ type: 'assistant', message: { id: 'm2', content: [{ type: 'text', text: ['```watcher-acts', JSON.stringify({ kind: 'promote', jobId, reason: REASON }), '```', 'Promoted what was ready.', 'HOPPER_DONE'].join('\n') }] } }),
].join('\n') + '\n';
const capture = (session: string): CheckpointCapture => ({
  taken: { branch: 'hopper/shed', base: 'b'.repeat(40), head: 'c'.repeat(40), commits: [], patch: gzipSync(''), session: gzipSync(session) },
});

const runEvents = (a: TestApp, type: string): DomainEvent[] => a.user(ADMIN_ID).store.events.recent(100, [type as DomainEvent['type']]).reverse();

describe('the waiting room watcher\'s answer (issue #3328)', () => {
  it('reads the acts from the run\'s agent session, keeps them on the trail, and releases the job it promotes', async () => {
    const machine: { checkpoint?: CheckpointCapture } = {};
    const herdr = createFakeHerdrClient(Object.assign(machine, { session: 'jh-test', turns: [DONE, DONE, DONE], repositories: [`${homedir()}/shed`] }));
    const db = tempDbPath();
    cleanup = db.cleanup;
    t = await startTestApp({
      dbPath: db.dbPath, plugins: { executors: EXECUTORS, machines: [{ name: 'local', plugin: 'local', options: { lanes: 2, workTree: '~/shed' } }] },
      seams: { herdr, waitingRoom: 'wait', watcherRuns: { everyMs: 100, minGapMs: 0 } },
    });
    const a = t;
    const token = await a.login();
    // Off until the job is in the room and the session names it.
    expect((await a.ui('/ui/api/waiting-room/watcher/settings', { level: 'off', overrides: [], sources: [] }, { token })).status).toBe(200);
    const ready: Job = await a.pull({ op: 'echo' }, { key: 'https://github.com/octo/app/issues/1', repo: 'octo/app', number: 1, labels: ['hopper'], body: 'work' });
    // Issue #3580: a second job of its repository, so the room needs judgment and the routine check starts a run.
    const tagged: Job = await a.pull({ op: 'echo' }, { key: 'https://github.com/octo/app/issues/2', repo: 'octo/app', number: 2, labels: ['hopper', 'hopper:wait'], body: 'work' });
    await waitFor(async () => (await a.job(ready.id)).status === 'held' && (await a.job(tagged.id)).status === 'held', { what: 'the jobs in the room' });
    machine.checkpoint = capture(sessionOf(ready.id));
    expect((await a.ui('/ui/api/waiting-room/watcher/settings', { level: 'auto-promote', overrides: [], sources: [], harness: 'herdr-claude' }, { token })).status).toBe(200);

    const [ended] = await waitFor(() => { const e = runEvents(a, 'waiting_room.watcher_run_ended'); return e.length ? e : undefined; }, { what: 'the run\'s end', timeoutMs: 15_000 });
    // Issue #3374: the run leaves the room as its promotion left it, so its own act starts no run.
    expect(ended!.data).toEqual({ outcome: 'recorded', acts: 1, dropped: 0, context: expect.objectContaining({ room: { [tagged.id]: expect.any(String) } }) });
    expect(herdr.checkpoints.map((k) => k.jobId)).toContain(ended!.jobId);
    const trail = (await a.api<{ acts: WatcherAct[] }>('GET', `/api/waiting-room/watcher?jobId=${ready.id}`)).body.acts;
    expect(trail).toMatchObject([{ kind: 'promote', outcome: 'applied', level: 'auto-promote', reason: REASON }]);
    await a.waitForStatus(ready.id, 'finished');
  });
});
