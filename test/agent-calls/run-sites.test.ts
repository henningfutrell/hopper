// The call sites of issue #3319 part 2 through the recorded agent-call API: a run that spans checks (a watcher run, a
// conductor turn) recorded in two phases — started with its job, completed with its end by any recorder, after a restart
// too —; an issue draft, on the `claude` drafter and on a provider's turn; and a plugin's own model call (`recordCall`).
// Each writes one supporting record with its caller, its job, the prompt and the answer. The real store; the `claude` CLI a
// fake on its path, a provider's turn a double.
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { gunzipSync } from 'node:zlib';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createAgentCalls } from '../../src/agent-calls/recorder.ts';
import { AGENT_CALL_GRACE_MS, AGENT_CALL_RUN_DEADLINE_MS, runDone, type AgentCallDialogue } from '../../src/domain/agent-calls.ts';
import type { UserStore } from '../../src/domain/ports.ts';
import type { Job } from '../../src/domain/types.ts';
import { createClaudeDrafter } from '../../src/issue-drafts/claude.ts';
import { pluginRecordCall } from '../../src/plugins/agent-call.ts';
import { DRAFT_CALLER, draftIssueWith, recordedDraftTurn } from '../../src/run-skills/draft.ts';
import { loadRunSkill } from '../../src/run-skills/index.ts';
import { fixedClock, useTempStore } from '../store/helpers.ts';

const t = useTempStore();
const BIN = join(import.meta.dirname, '..', 'plugins', 'fake-claude.mjs');
const KEYS = ['FAKE_CLAUDE_OUT', 'FAKE_CLAUDE_MODE', 'FAKE_CLAUDE_STRUCTURED'];
const saved: Record<string, string | undefined> = {};
let dir: string;
beforeEach(() => {
  for (const k of KEYS) saved[k] = process.env[k];
  dir = mkdtempSync(join(tmpdir(), 'jh-run-sites-'));
  process.env.FAKE_CLAUDE_OUT = join(dir, 'rec.json');
  delete process.env.FAKE_CLAUDE_MODE;
  process.env.FAKE_CLAUDE_STRUCTURED = JSON.stringify({ title: 'Export button does nothing', body: '## Summary\n\nThe export button does nothing.', labels: [], notes: 'rephrased' });
});
afterEach(() => {
  for (const k of KEYS) { if (saved[k] === undefined) delete process.env[k]; else process.env[k] = saved[k]; }
  rmSync(dir, { recursive: true, force: true });
});

function recorder(store: UserStore, on = true, prefix = 'call') {
  let n = 0;
  return createAgentCalls({ repo: store.agentCalls, settings: () => ({ on }), clock: fixedClock(), id: () => `${prefix}-${++n}`, warn: () => undefined });
}
const dialogueOf = (store: UserStore, id: string): AgentCallDialogue => JSON.parse(gunzipSync(store.agentCalls.dialogue(id)!).toString('utf8')) as AgentCallDialogue;
const answerOf = (store: UserStore, id: string): string | undefined => {
  const part = dialogueOf(store, id).turns[0]?.parts[0];
  return part?.kind === 'text' ? part.text : undefined;
};
const runJob = (over: Partial<Job> = {}): Job => ({
  id: 'run-1', spec: { executor: 'claude', payload: { prompt: 'Garden the room.' } }, priority: 90, status: 'finished', approved: true,
  createdAt: '2026-12-14T00:00:00.000Z', updatedAt: '2026-12-14T00:00:00.000Z', attempts: 1, result: { text: 'Promoted job-7.' }, ...over,
} as Job);
const BEGIN = { class: 'supporting', caller: { subsystem: 'room-watcher', actor: { kind: 'hopper' } }, callee: { harness: 'claude', requestedModel: 'opus' }, scope: { jobId: 'run-1' } } as const;
const input = { repo: 'acme/widgets', text: 'The export button does nothing.' };
const scope = { repos: ['acme/widgets'] };

describe('a run recorded in two phases (issue #3319)', () => {
  it('begin keeps a started record of the run\'s job; end, from another recorder (a restart), completes it once', async () => {
    const store = t.open(t.url());
    recorder(store).begin(BEGIN);
    const open = store.agentCalls.get('call-1')!;
    expect(open).toMatchObject({ ...BEGIN, outcome: 'started' });
    expect(Date.parse(open.deadlineAt) - Date.parse(open.startedAt)).toBe(AGENT_CALL_RUN_DEADLINE_MS + AGENT_CALL_GRACE_MS);

    const after = recorder(store, true, 'other');
    await after.end({ jobId: 'run-1', subsystem: 'room-watcher' }, runDone(runJob()));
    expect(store.agentCalls.get('call-1')).toMatchObject({ outcome: 'answered', endedAt: expect.any(String) });
    expect(dialogueOf(store, 'call-1').turns[0]?.prompt).toBe('Garden the room.');
    expect(answerOf(store, 'call-1')).toBe('Promoted job-7.');
    // Ended again (a second host's check): nothing changes, and no record is added.
    await after.end({ jobId: 'run-1', subsystem: 'room-watcher' }, runDone(runJob({ status: 'failed', error: 'late' })));
    expect(store.agentCalls.list().map((r) => [r.id, r.outcome])).toEqual([['call-1', 'answered']]);
    store.close();
  });

  it('an end of another subsystem or job leaves the record; recording off keeps none', async () => {
    const store = t.open(t.url());
    const calls = recorder(store);
    calls.begin(BEGIN);
    await calls.end({ jobId: 'run-1', subsystem: 'conductor:c1' }, runDone(runJob()));
    await calls.end({ jobId: 'run-2', subsystem: 'room-watcher' }, runDone(runJob()));
    expect(store.agentCalls.get('call-1')?.outcome).toBe('started');
    recorder(store, false, 'off').begin({ ...BEGIN, scope: { jobId: 'run-3' } });
    expect(store.agentCalls.list({ jobId: 'run-3' })).toEqual([]);
    store.close();
  });

  it('how a run ended: answered with its result, cancelled, or an error with its error, also when its job is gone', () => {
    expect(runDone(runJob())).toEqual({ prompt: 'Garden the room.', outcome: 'answered', text: 'Promoted job-7.' });
    expect(runDone(runJob({ status: 'cancelled' }))).toEqual({ prompt: 'Garden the room.', outcome: 'cancelled' });
    expect(runDone(runJob({ status: 'failed', error: 'no lane' }))).toEqual({ prompt: 'Garden the room.', outcome: 'error', error: 'no lane' });
    expect(runDone(undefined)).toEqual({ prompt: '', outcome: 'error', error: 'its job is gone' });
  });
});

describe('issue drafts, recorded (issue #3319)', () => {
  it('the claude drafter: one record, caller issue-drafts, the person who asked, the prompt and the answer', async () => {
    const store = t.open(t.url());
    const drafter = createClaudeDrafter({ cwd: dir, bin: BIN, timeoutMs: 5000, calls: recorder(store), actor: { kind: 'person', id: 'u1' } });
    const draft = await drafter.draft(loadRunSkill('file-issue'), input, scope, new AbortController().signal);
    expect(draft).toMatchObject({ title: 'Export button does nothing' });
    expect(store.agentCalls.get('call-1')).toMatchObject({
      class: 'supporting', caller: { subsystem: DRAFT_CALLER, actor: { kind: 'person', id: 'u1' } }, outcome: 'answered',
      callee: { harness: 'claude-code', provider: 'anthropic', requestedModel: 'sonnet' },
    });
    expect(dialogueOf(store, 'call-1').turns[0]?.prompt).toContain('The export button does nothing.');
    expect(JSON.parse(answerOf(store, 'call-1')!)).toMatchObject({ title: 'Export button does nothing', notes: 'rephrased' });
    store.close();
  });

  it('a provider\'s turn: its CLI as the callee and the model that ran; a timed-out turn is a timeout, answered as before', async () => {
    const store = t.open(t.url());
    const calls = recorder(store);
    const rec = { calls, callee: { harness: 'codex', requestedModel: 'gpt-5' } };
    const answer = { title: 'Export button does nothing', body: 'The export button does nothing.', labels: [], notes: '' };
    const ok = await draftIssueWith(recordedDraftTurn(rec, async () => ({ answer, model: 'gpt-5-codex' })), input, scope, new AbortController().signal);
    expect(ok).toMatchObject({ draft: { title: 'Export button does nothing' }, model: 'gpt-5-codex' });
    expect(store.agentCalls.get('call-1')).toMatchObject({ caller: { subsystem: DRAFT_CALLER, actor: { kind: 'hopper' } }, callee: { harness: 'codex', requestedModel: 'gpt-5', model: 'gpt-5-codex' }, outcome: 'answered' });
    const late = await draftIssueWith(recordedDraftTurn(rec, async () => ({ error: 'codex on this machine: timed out after 5000 ms' })), input, scope, new AbortController().signal);
    expect(late).toEqual({ error: 'codex on this machine: timed out after 5000 ms' });
    expect(store.agentCalls.get('call-2')).toMatchObject({ outcome: 'timeout', error: 'codex on this machine: timed out after 5000 ms' });
    store.close();
  });
});

describe('a plugin\'s own model call, recorded (issue #3319)', () => {
  it('recordCall: one record, caller plugin:<id>, its job, the prompt, the answer, the model and the cost', async () => {
    const store = t.open(t.url());
    const record = pluginRecordCall({ plugin: 'gate-router', calls: recorder(store) });
    const pick = await record({ prompt: '{"options":["a","b"]}', harness: 'claude-code', provider: 'anthropic', model: 'haiku', jobId: 'j1', repo: 'octo/app' },
      async () => ({ value: 'a', text: '{"pick":"a"}', model: 'claude-haiku-5-5', costUsd: 0.001 }));
    expect(pick).toBe('a');
    expect(store.agentCalls.get('call-1')).toMatchObject({
      class: 'supporting', caller: { subsystem: 'plugin:gate-router', actor: { kind: 'hopper' } }, scope: { jobId: 'j1', repo: 'octo/app' }, outcome: 'answered',
      callee: { harness: 'claude-code', provider: 'anthropic', requestedModel: 'haiku', model: 'claude-haiku-5-5' }, use: { costUsd: 0.001 },
    });
    expect(dialogueOf(store, 'call-1').turns[0]?.prompt).toBe('{"options":["a","b"]}');
    expect(answerOf(store, 'call-1')).toBe('{"pick":"a"}');
    store.close();
  });

  it('a throw is recorded and thrown again; with no recorder the call runs alone', async () => {
    const store = t.open(t.url());
    const record = pluginRecordCall({ plugin: 'p', calls: recorder(store) });
    await expect(record({ prompt: 'x' }, async () => { throw Object.assign(new Error('timed out after 10 ms'), { name: 'TimeoutError' }); })).rejects.toThrow('timed out');
    expect(store.agentCalls.get('call-1')).toMatchObject({ outcome: 'timeout', error: 'timed out after 10 ms' });
    expect(await pluginRecordCall({ plugin: 'p' })({ prompt: 'x' }, async () => ({ value: 7 }))).toBe(7);
    expect(store.agentCalls.list()).toHaveLength(1);
    store.close();
  });
});
