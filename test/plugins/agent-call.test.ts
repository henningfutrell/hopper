// A plugin's host function for a model call (issue #3317): the locked-down print runner asked with the plugin's prompt,
// model and schema, in its scratch dir, and the call recorded as a supporting call of `plugin:<id>` with its prompt, answer,
// served model, tokens and cost; a run that fails answers `{ error }` and is recorded as its outcome. With no recorder the
// call runs and nothing is kept. Every plugin's context carries it.
import { gunzipSync } from 'node:zlib';
import { mkdtempSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { describe, expect, it } from 'vitest';
import { createAgentCalls } from '../../src/agent-calls/recorder.ts';
import { pluginAgentCall } from '../../src/plugins/agent-call.ts';
import type { claudePrint, ClaudePrintOptions } from '../../src/plugins/claude-print.ts';
import { instantiate } from '../../src/plugins/router-slot.ts';
import type { PluginContext, PluginDefinition } from '../../src/plugins/sdk.ts';
import { fixedClock, useTempStore } from '../store/helpers.ts';

const t = useTempStore();
const SCHEMA = { type: 'object', properties: { verdict: { type: 'string' } }, required: ['verdict'] };
const RESULT = { total_cost_usd: 0.004, num_turns: 1, modelUsage: { 'claude-haiku-5-5': { inputTokens: 30, outputTokens: 5, cacheReadInputTokens: 100, cacheCreationInputTokens: 10 } } };

/** A print runner that answers `said`, and keeps what it was asked. */
function fakePrint(said: Record<string, unknown>, result: unknown = RESULT) {
  const asked: { options: ClaudePrintOptions; prompt: string }[] = [];
  const print = (async (options: ClaudePrintOptions, _schema: unknown, prompt: string) => {
    asked.push({ options, prompt });
    if (!('error' in said)) options.onResult?.(result);
    return said;
  }) as unknown as typeof claudePrint;
  return { print, asked };
}

describe('a plugin\'s agentCall', () => {
  it('asks the print runner and records the call as the plugin\'s', async () => {
    const store = t.open(t.url());
    let n = 0;
    const calls = createAgentCalls({ repo: store.agentCalls, settings: () => undefined, clock: fixedClock(), id: () => `call-${++n}`, warn: () => undefined });
    const { print, asked } = fakePrint({ verdict: 'ok', model: 'claude-haiku-5-5' });
    const call = pluginAgentCall({ plugin: 'my-advisor', cwd: '/scratch', userEnv: { CLAUDE_CONFIG_DIR: '/c' }, calls, print });
    expect(await call({ prompt: 'Is it fine?', model: 'haiku', effort: 'low', jsonSchema: SCHEMA, jobId: 'job-1', repo: 'o/r' })).toEqual({ output: { verdict: 'ok' }, model: 'claude-haiku-5-5', costUsd: 0.004 });
    expect(asked[0]).toMatchObject({ prompt: 'Is it fine?', options: { bin: 'claude', model: 'haiku', effort: 'low', cwd: '/scratch', jsonSchema: SCHEMA, userEnv: { CLAUDE_CONFIG_DIR: '/c' } } });
    expect(store.agentCalls.get('call-1')).toMatchObject({
      class: 'supporting', caller: { subsystem: 'plugin:my-advisor', actor: { kind: 'hopper' } }, scope: { jobId: 'job-1', repo: 'o/r' }, outcome: 'answered',
      callee: { harness: 'claude-code', provider: 'anthropic', requestedModel: 'haiku', effort: 'low', model: 'claude-haiku-5-5' },
      use: { input: 30, output: 5, cacheRead: 100, cacheWrite: 10, costUsd: 0.004 },
    });
    const dialogue = JSON.parse(gunzipSync(store.agentCalls.dialogue('call-1')!).toString('utf8')) as { turns: { prompt?: string; parts: { text?: string }[] }[] };
    expect(dialogue.turns[0]).toMatchObject({ prompt: 'Is it fine?', parts: [{ kind: 'text', text: '{"verdict":"ok"}' }] });
    store.close();
  });

  it('answers a failed run as { error } and records its outcome', async () => {
    const store = t.open(t.url());
    let n = 0;
    const calls = createAgentCalls({ repo: store.agentCalls, settings: () => undefined, clock: fixedClock(), id: () => `call-${++n}`, warn: () => undefined });
    const call = (error: string) => pluginAgentCall({ plugin: 'p', cwd: '/s', userEnv: {}, calls, print: fakePrint({ error }).print })({ prompt: 'x', model: 'm', jsonSchema: SCHEMA });
    expect(await call('timeout after 10ms')).toEqual({ error: 'timeout after 10ms' });
    expect(await call('aborted')).toEqual({ error: 'aborted' });
    expect(await call('claude exited 1: no')).toEqual({ error: 'claude exited 1: no' });
    expect(['call-1', 'call-2', 'call-3'].map((id) => store.agentCalls.get(id)?.outcome)).toEqual(['timeout', 'cancelled', 'error']);
    expect(store.agentCalls.get('call-3')?.error).toBe('claude exited 1: no');
    store.close();
  });

  it('runs with no recorder and keeps nothing', async () => {
    const call = pluginAgentCall({ plugin: 'p', cwd: '/s', userEnv: {}, print: fakePrint({ verdict: 'fine' }).print });
    expect(await call({ prompt: 'x', model: 'm', jsonSchema: SCHEMA })).toEqual({ output: { verdict: 'fine' }, costUsd: 0.004 });
  });

  it('is in every plugin\'s context', async () => {
    let seen: PluginContext | undefined;
    const def = { id: 'pass', role: 'router', detect: () => ({ status: 'available' }), create: (ctx: PluginContext) => { seen = ctx; return { name: 'pass', advise: async () => ({ machineId: 'local', reason: 'x', source: 'plugin' }) }; } } as unknown as PluginDefinition;
    const dataDir = mkdtempSync(join(tmpdir(), 'agent-call-'));
    const deps = { kit: { env: () => undefined, secretName: (s: string) => s }, clock: fixedClock(), logger: { info() {}, warn() {} }, dataDir, userEnv: {}, find: () => def } as unknown as Parameters<typeof instantiate>[2];
    expect((await instantiate('router', { name: 'pass', plugin: 'pass' }, deps)).ok).toBe(true);
    expect(typeof seen?.agentCall).toBe('function');
  });
});
