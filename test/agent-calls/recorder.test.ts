// The recorded agent-call API (issue #3317) over the real store: a `started` record before the call, completed with the
// dialogue, tokens, cost, end time and outcome; a call a restart cut off keeps its record, marked cut off; secrets in a prompt
// or an answer are masked; the record points at its usage events and the usage events are not touched; the retention sweep
// is the only removal; off in Settings, nothing is recorded.
import { gunzipSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import type { AgentCallAsk, AgentCallDialogue } from '../../src/domain/agent-calls.ts';
import type { UserStore } from '../../src/domain/ports.ts';
import { createAgentCalls } from '../../src/agent-calls/recorder.ts';
import { fixedClock, useTempStore } from '../store/helpers.ts';

const t = useTempStore();

const ask: AgentCallAsk = {
  class: 'supporting', caller: { subsystem: 'questions', actor: { kind: 'hopper' } },
  callee: { harness: 'claude-code', provider: 'anthropic', requestedModel: 'sonnet', effort: 'low' },
  scope: { repo: 'o/r', jobId: 'job-1', issue: 'o/r#7' }, prompt: 'Which branch?', timeoutMs: 60_000,
};

const dialogueOf = (store: UserStore, id: string): AgentCallDialogue => JSON.parse(gunzipSync(store.agentCalls.dialogue(id)!).toString('utf8')) as AgentCallDialogue;

const recorder = (store: UserStore, clock = fixedClock(), held: readonly string[] = []) => {
  let n = 0;
  return createAgentCalls({ repo: store.agentCalls, settings: () => store.settings.getAgentCalls(), clock, held: () => held, id: () => `call-${++n}`, warn: () => undefined });
};

describe('a call through the agent-call API', () => {
  it('writes a started record before the call, then completes it with the dialogue, tokens, cost, end time and outcome', async () => {
    const store = t.open(t.url());
    const clock = fixedClock('2026-12-09T10:00:00.000Z');
    const calls = recorder(store, clock);
    const value = await calls.record(ask, async () => {
      expect(store.agentCalls.get('call-1')).toMatchObject({ outcome: 'started', startedAt: '2026-12-09T10:00:00.000Z', caller: ask.caller, scope: ask.scope });
      clock.set('2026-12-09T10:00:03.000Z');
      return {
        value: 'main', text: 'Use main.', callee: { model: 'claude-sonnet-5-5' }, use: { input: 120, output: 8, cacheRead: 40, cacheWrite: 2, costUsd: 0.0012 },
        usageEvents: [{ jobId: 'job-1', session: 's-1', id: 'msg-1' }],
      };
    });
    expect(value).toBe('main');
    expect(store.agentCalls.get('call-1')).toEqual({
      id: 'call-1', class: 'supporting', caller: ask.caller, callee: { ...ask.callee, model: 'claude-sonnet-5-5' }, scope: ask.scope,
      startedAt: '2026-12-09T10:00:00.000Z', deadlineAt: '2026-12-09T10:02:00.000Z', endedAt: '2026-12-09T10:00:03.000Z', durationMs: 3000, outcome: 'answered',
      use: { input: 120, output: 8, cacheRead: 40, cacheWrite: 2, costUsd: 0.0012 }, usageEvents: [{ jobId: 'job-1', session: 's-1', id: 'msg-1' }],
      dialogueBytes: expect.any(Number) as number,
    });
    expect(dialogueOf(store, 'call-1').turns).toEqual([{ index: 0, at: '2026-12-09T10:00:00.000Z', prompt: 'Which branch?', parts: [{ kind: 'text', text: 'Use main.' }] }]);
    // The usage events stay the rollup: the record only points at them.
    expect(store.usageEvents.list({ jobId: 'job-1' })).toEqual([]);
    expect(store.agentCalls.list({ jobId: 'job-1' }).map((r) => r.id)).toEqual(['call-1']);
    store.close();
  });

  it('keeps a whole conversation, the first prompt the ask\'s', async () => {
    const store = t.open(t.url());
    await recorder(store).record({ ...ask, class: 'job', caller: { subsystem: 'job', actor: { kind: 'agent', id: 'job-1' } } }, async () => ({
      value: undefined, turns: [
        { index: 0, parts: [{ kind: 'reasoning', text: 'Look first.' }, { kind: 'tool', id: 't1', name: 'Bash', title: 'git branch', input: 'git branch', result: '* main' }] },
        { index: 1, prompt: 'And now?', parts: [{ kind: 'subagent', id: 's1', name: 'Task', title: 'check', prompt: 'check it', result: 'ok' }, { kind: 'text', text: 'Done.' }] },
      ],
    }));
    const d = dialogueOf(store, 'call-1');
    expect(d.turns.map((x) => x.prompt)).toEqual(['Which branch?', 'And now?']);
    expect(d.turns[0]!.parts.map((p) => p.kind)).toEqual(['reasoning', 'tool']);
    expect(store.agentCalls.get('call-1')).toMatchObject({ class: 'job', caller: { subsystem: 'job', actor: { kind: 'agent', id: 'job-1' } } });
    store.close();
  });

  it('masks secrets in a prompt, an answer and an error, by pattern and the vault secrets of its job by value', async () => {
    const store = t.open(t.url());
    const token = `ghp_${'a'.repeat(36)}`, vault = 'correct-horse-battery-staple';
    const calls = recorder(store, fixedClock(), [vault]);
    await calls.record({ ...ask, prompt: `Push with ${token} and ${vault}.` }, async () => ({ value: 1, text: `I used ${vault} and sk-ant-api03-${'b'.repeat(30)}.` }));
    await expect(calls.record(ask, async () => { throw new Error(`refused: ${vault}`); })).rejects.toThrow('refused');
    const json = JSON.stringify(dialogueOf(store, 'call-1'));
    expect(json).not.toContain(token);
    expect(json).not.toContain(vault);
    expect(json).not.toContain('sk-ant-api03');
    expect(json).toContain('[vault secret, masked]');
    expect(store.agentCalls.get('call-2')).toMatchObject({ outcome: 'error', error: 'refused: [vault secret, masked]' });
    store.close();
  });

  it('completes the record as a timeout or a cancel, and throws again', async () => {
    const store = t.open(t.url());
    const calls = recorder(store);
    await expect(calls.record(ask, () => Promise.reject(new DOMException('took too long', 'TimeoutError')))).rejects.toThrow('took too long');
    const stop = new AbortController();
    await expect(calls.record(ask, (signal) => { stop.abort(); expect(signal.aborted).toBe(true); return Promise.reject(new Error('aborted')); }, stop.signal)).rejects.toThrow('aborted');
    expect(store.agentCalls.get('call-1')?.outcome).toBe('timeout');
    expect(store.agentCalls.get('call-2')?.outcome).toBe('cancelled');
    store.close();
  });

  it('keeps the started record of a call a restart cut off, and the sweep marks it cut off once its deadline passed', async () => {
    const url = t.url();
    const store = t.open(url);
    const clock = fixedClock('2026-12-09T10:00:00.000Z');
    // The call never ends: the hopper stops during it.
    void recorder(store, clock).record(ask, () => new Promise<never>(() => undefined));
    await Promise.resolve();
    expect(store.agentCalls.get('call-1')?.outcome).toBe('started');
    store.close();
    const again = t.open(url);
    const later = fixedClock('2026-12-09T10:01:00.000Z');
    // Before its deadline (its timeout and a minute), the record stays started: it may be another hopper's call that still runs.
    expect(recorder(again, later).sweep()).toEqual({ cutOff: 0, pruned: 0 });
    later.set('2026-12-09T10:02:01.000Z');
    expect(recorder(again, later).sweep()).toEqual({ cutOff: 1, pruned: 0 });
    expect(again.agentCalls.get('call-1')).toMatchObject({ outcome: 'cut_off', endedAt: '2026-12-09T10:02:01.000Z', error: 'the hopper stopped during the call' });
    // Append-only: a complete record is not completed again.
    expect(again.agentCalls.finish('call-1', { endedAt: '2026-12-09T10:03:00.000Z', outcome: 'answered' })).toBe(false);
    again.close();
  });

  it('removes only the complete records past the retention, and records nothing while off in Settings', async () => {
    const store = t.open(t.url());
    const clock = fixedClock('2026-11-01T10:00:00.000Z');
    await recorder(store, clock).record(ask, async () => ({ value: 1 }));
    clock.set('2026-12-09T10:00:00.000Z');
    store.settings.setAgentCalls({ on: true, retentionDays: 30, maxRecordBytes: 1024 * 1024, archiveRetentionDays: 365, readLogRetentionDays: 365 });
    const calls = recorder(store, clock);
    expect(calls.sweep()).toEqual({ cutOff: 0, pruned: 1 });
    store.settings.setAgentCalls({ on: false, retentionDays: 30, maxRecordBytes: 1024 * 1024, archiveRetentionDays: 365, readLogRetentionDays: 365 });
    expect(await calls.record(ask, async () => ({ value: 'quiet' }))).toBe('quiet');
    expect(store.agentCalls.list()).toEqual([]);
    store.close();
  });

  it('holds the dialogue to the size cap', async () => {
    const store = t.open(t.url());
    store.settings.setAgentCalls({ on: true, retentionDays: 30, maxRecordBytes: 4096, archiveRetentionDays: 365, readLogRetentionDays: 365 });
    await recorder(store).record(ask, async () => ({ value: 1, turns: Array.from({ length: 20 }, (_, i) => ({ index: i, parts: [{ kind: 'text' as const, text: 'z'.repeat(400) }] })) }));
    const r = store.agentCalls.get('call-1')!;
    expect(r.truncated).toBe(true);
    expect(r.dialogueBytes).toBeLessThanOrEqual(4096);
    expect(dialogueOf(store, 'call-1').turns[0]!.prompt).toBe('Which branch?');
    store.close();
  });
});
