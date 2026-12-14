// The job agents' calls of issue #3319 part 3 over the real store: each run of a job's agent is one `job` record, caller
// `job`, the job's agent the actor, started as the run claims the job and completed as it ends — its dialogue the run's turns
// of the session read then (else the checkpoint's, the only copy when its machine is lost), its tokens and cost those of the
// run's usage events, which it links, but the model proxy's (each proxied call links its own). A later run's record is never
// the one an earlier run's end completes.
import { gzipSync, gunzipSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import { createAgentCalls } from '../../src/agent-calls/recorder.ts';
import type { AgentCallDialogue } from '../../src/domain/agent-calls.ts';
import { jobRunDone } from '../../src/domain/job-calls.ts';
import type { UserStore } from '../../src/domain/ports.ts';
import type { Job } from '../../src/domain/types.ts';
import type { UsageEvent } from '../../src/domain/usage-events.ts';
import { beginJobCall, endJobCall } from '../../src/engine/job-calls.ts';
import { waitFor } from '../support/wait.ts';
import { fixedClock, spec, useTempStore } from '../store/helpers.ts';

const t = useTempStore();
const line = (o: object): string => JSON.stringify(o);
const gz = (text: string): Buffer => gzipSync(Buffer.from(text, 'utf8'));
const session = (turns: [string, string, string][]): Buffer => gz(turns.flatMap(([at, prompt, answer]) => [
  line({ type: 'user', timestamp: at, message: { content: prompt } }),
  line({ type: 'assistant', timestamp: at, message: { content: [{ type: 'text', text: answer }] } }),
]).join('\n'));

function setup() {
  const clock = fixedClock('2026-12-14T10:00:00.000Z'), store = t.open(t.url(), clock);
  let n = 0;
  const agentCalls = createAgentCalls({ repo: store.agentCalls, settings: () => store.settings.getAgentCalls(), clock, id: () => `call-${++n}`, warn: () => undefined });
  const executors = { get: () => ({ harness: { harness: 'claude-code', sources: ['log' as const] } }) } as unknown as Parameters<typeof beginJobCall>[0]['executors'];
  return { store, clock, c: { store, executors, agentCalls } };
}

const running = (store: UserStore, startedAt: string, extra: Partial<Job['spec']> = {}): Job => {
  const job = store.jobs.create({ ...spec, ...extra, payload: { ...spec.payload, prompt: 'Fix the parser.', model: 'opus' } }, 1, { source: 'gh', kind: 'github', key: 'acme/widgets#7', repo: 'acme/widgets', number: 7 });
  return store.jobs.update(job.id, { status: 'running', startedAt });
};
const event = (jobId: string, id: string, at: string, source: UsageEvent['source'], input: number, costUsd: number): UsageEvent => ({
  id, jobId, session: 's1', harness: 'claude-code', source, model: 'claude-opus-5-5', at, readAt: at, input, output: 2, cacheRead: 3, cacheWrite: 4, costUsd,
});
const dialogueOf = (store: UserStore, id: string): AgentCallDialogue => JSON.parse(gunzipSync(store.agentCalls.dialogue(id)!).toString('utf8')) as AgentCallDialogue;
const done = (store: UserStore, id: string): Promise<unknown> => waitFor(() => store.agentCalls.get(id)?.outcome !== 'started', { what: `record ${id} completed` });

describe('a job agent\'s run as an agent-call record (issue #3319 part 3)', () => {
  it('is one job record: started with the run, completed with its turns, its usage events but the proxy\'s, their tokens and cost', async () => {
    const { store, c } = setup();
    const job = running(store, '2026-12-14T10:00:00.000Z');
    beginJobCall(c, job);
    expect(store.agentCalls.get('call-1')).toMatchObject({
      class: 'job', outcome: 'started', caller: { subsystem: 'job', actor: { kind: 'agent', id: job.id } },
      callee: { harness: 'claude-code', provider: 'anthropic', requestedModel: 'opus' }, scope: { jobId: job.id, repo: 'acme/widgets', issue: 'acme/widgets#7' },
    });
    store.usageEvents.add([
      event(job.id, 'old', '2026-12-14T09:00:00.000Z', 'log', 1000, 1),
      event(job.id, 'm1', '2026-12-14T10:01:00.000Z', 'log', 10, 0.5),
      event(job.id, 'm2', '2026-12-14T10:02:00.000Z', 'log', 20, 0.25),
      event(job.id, 'p1', '2026-12-14T10:03:00.000Z', 'proxy', 500, 9),
    ]);
    const read = session([['2026-12-14T09:00:00.000Z', 'An earlier run', 'Earlier.'], ['2026-12-14T10:01:00.000Z', 'Fix the parser.', 'Fixed it.']]);
    endJobCall(c, job.id, { outcome: { kind: 'finished', result: { summary: 'Fixed it.' } } }, read);
    await done(store, 'call-1');

    const r = store.agentCalls.get('call-1')!;
    expect(r).toMatchObject({ outcome: 'answered', callee: { model: 'claude-opus-5-5' }, use: { input: 30, output: 4, cacheRead: 6, cacheWrite: 8, costUsd: 0.75 } });
    expect(r.usageEvents).toEqual([{ jobId: job.id, session: 's1', id: 'm1' }, { jobId: job.id, session: 's1', id: 'm2' }]);
    const d = dialogueOf(store, 'call-1');
    expect(d.turns.map((x) => x.prompt)).toEqual(['Fix the parser.']);
    expect(d.turns[0]!.parts).toEqual([{ kind: 'text', text: 'Fixed it.' }]);
  });

  it('takes the dialogue from the checkpoint when no session was read (a lost machine), and records the move as an error', async () => {
    const { store, c } = setup();
    const job = running(store, '2026-12-14T10:00:00.000Z');
    beginJobCall(c, job);
    store.checkpoints.put({ jobId: job.id, at: '2026-12-14T10:05:00.000Z', patch: gz(''), session: session([['2026-12-14T10:01:00.000Z', 'Fix the parser.', 'Working on it.']]) });
    endJobCall(c, job.id, { moved: 'its machine was lost' });
    await done(store, 'call-1');
    expect(store.agentCalls.get('call-1')).toMatchObject({ outcome: 'error', error: 'the run left its machine: its machine was lost' });
    expect(dialogueOf(store, 'call-1').turns[0]!.parts).toEqual([{ kind: 'text', text: 'Working on it.' }]);
  });

  it('completes the run that ended, never the next run\'s record begun meanwhile', async () => {
    const { store, c } = setup();
    const job = running(store, '2026-12-14T10:00:00.000Z');
    beginJobCall(c, job);
    endJobCall(c, job.id, { parked: 'the hopper parked it to run again later' }, session([['2026-12-14T10:01:00.000Z', 'Fix the parser.', 'Half done.']]));
    // The next run claims the job before the first end's session is unpacked.
    beginJobCall(c, store.jobs.update(job.id, { startedAt: '2026-12-14T10:10:00.000Z' }));
    await done(store, 'call-1');
    expect(store.agentCalls.get('call-1')).toMatchObject({ outcome: 'cancelled', error: 'the hopper parked it to run again later' });
    expect(store.agentCalls.get('call-2')).toMatchObject({ outcome: 'started' });
  });

  it('keeps the agent route that picked the job\'s agent at intake, its fallback and why (issue #3329)', async () => {
    const { store, c } = setup();
    const agentRoute = { caller: 'job', tier: 'cheap' as const, entry: 'job/cheap', source: 'edited' as const, fallback: { reason: 'the guardrails allow no opus' }, agent: { harness: 'claude-code', provider: 'anthropic', model: 'sonnet' } };
    const job = running(store, '2026-12-14T10:00:00.000Z', { agentRoute });
    beginJobCall(c, job);
    const { agent: _agent, ...route } = agentRoute;
    expect(store.agentCalls.get('call-1')).toMatchObject({ outcome: 'started', route });
    endJobCall(c, job.id, { outcome: { kind: 'finished', result: 'ok' } });
    await done(store, 'call-1');
    expect(store.agentCalls.get('call-1')!.route).toEqual(route);
  });

  it('keeps no route for a job no route picked', () => {
    const { store, c } = setup();
    beginJobCall(c, running(store, '2026-12-14T10:00:00.000Z'));
    expect(store.agentCalls.get('call-1')!.route).toBeUndefined();
  });

  it('records nothing with recording off', () => {
    const { store, c } = setup();
    store.settings.setAgentCalls({ on: false, retentionDays: 30, maxRecordBytes: 1024 * 1024, archiveRetentionDays: 365, readLogRetentionDays: 365 });
    const job = running(store, '2026-12-14T10:00:00.000Z');
    beginJobCall(c, job);
    endJobCall(c, job.id, { outcome: { kind: 'finished', result: 'ok' } });
    expect(store.agentCalls.list({ jobId: job.id })).toEqual([]);
  });
});

describe('jobRunDone', () => {
  const job = { id: 'j', spec: { executor: 'claude', payload: { prompt: 'Do it.' } } } as unknown as Job;
  it('says how the run ended: answered, with its result or question as text when no turn was read; cancelled; an error', () => {
    expect(jobRunDone(job, { outcome: { kind: 'finished', result: 'Done.' } }, [], [])).toEqual({ prompt: 'Do it.', outcome: 'answered', text: 'Done.' });
    expect(jobRunDone(job, { outcome: { kind: 'question', question: { text: 'Which branch?', recentOutput: '', detectedBy: 'marker' } } } as never, [], [])).toMatchObject({ outcome: 'answered', text: 'Which branch?' });
    expect(jobRunDone(job, { outcome: { kind: 'finished', result: 'Done.' }, cancelled: true }, [], [])).toEqual({ prompt: 'Do it.', outcome: 'cancelled' });
    expect(jobRunDone(job, { outcome: { kind: 'failed', error: 'timed out' } }, [], [])).toEqual({ prompt: 'Do it.', outcome: 'error', error: 'timed out' });
  });
});
