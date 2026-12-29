// The usage events' pure part (issue #3019): the calls a Claude print-mode answer and a session log give, the identifiers
// an event may keep, and how an executor's jobs are metered.
import { describe, expect, it } from 'vitest';
import { printTurnTokenUse, sessionTokenUse } from '../../src/domain/token-usage.ts';
import { DEFAULT_USAGE_EVENT_SETTINGS, harnessAdapterProblem, ident, isHarness, meteringOf, modelNamed, requestedModelOf, retentionCut, usageEvent, usageEventSettingsOf, type HarnessAdapter, type UsageEvent } from '../../src/domain/usage-events.ts';

const AT = { jobId: 'j1', session: 's1', harness: 'claude-code', source: 'log', readAt: '2026-12-02T10:00:00.000Z' } as const;
const LOG: HarnessAdapter = { harness: 'claude-code', sources: ['log'] };
const PRINT = (harness: string): HarnessAdapter => ({ harness, sources: ['print'] });
const TEXT = 'Fix the shed door, my key is hunter2';

describe('usage events', () => {
  it('reads one call per model of a print-mode answer, its id the answer\'s own', () => {
    const use = printTurnTokenUse({ uuid: 'u-1', session_id: 's1', duration_api_ms: 1200, num_turns: 3, result: TEXT,
      modelUsage: { 'claude-opus-5-5': { inputTokens: 10, outputTokens: 20, cacheReadInputTokens: 30, cacheCreationInputTokens: 40 } } }, { first: '2026-12-02T09:00:00.000Z', last: '2026-12-02T09:01:00.000Z' });
    expect(use?.calls).toEqual([{ id: 'u-1:claude-opus-5-5', turn: 'u-1', model: 'claude-opus-5-5', at: '2026-12-02T09:00:00.000Z', input: 10, output: 20, cacheRead: 30, cacheWrite: 40, status: 'ok', durationMs: 1200 }]);
    expect(JSON.stringify(use)).not.toContain('hunter2');
  });

  it('counts a message\'s tool uses across the lines it streamed on, each once', () => {
    const line = (content: object[]): string => JSON.stringify({ type: 'assistant', requestId: 'req_1', timestamp: '2026-12-02T09:00:00.000Z', message: { id: 'm1', model: 'claude-opus-5-5', content, usage: { input_tokens: 1, output_tokens: 2 } } });
    const use = sessionTokenUse([line([{ type: 'tool_use', id: 't1', name: 'Read', input: {} }]), line([{ type: 'tool_use', id: 't2', name: 'Bash', input: { command: TEXT } }]), line([{ type: 'tool_use', id: 't1', name: 'Read', input: {} }])].join('\n'));
    expect(use.calls).toEqual([{ id: 'req_1', model: 'claude-opus-5-5', at: '2026-12-02T09:00:00.000Z', input: 1, output: 2, cacheRead: 0, cacheWrite: 0, toolCalls: 2, toolHash: expect.stringMatching(/^[0-9a-f]{16}$/) }]);
  });

  it('gives a call with tool uses a tool hash of their names and inputs, never their text (issue #3023 part 20)', () => {
    const line = (request: string, content: object[]): string => JSON.stringify({ type: 'assistant', requestId: request, timestamp: '2026-12-02T09:00:00.000Z', message: { id: `m-${request}`, model: 'claude-opus-5-5', content, usage: { input_tokens: 1, output_tokens: 2 } } });
    const bash = (id: string, command: string): object => ({ type: 'tool_use', id, name: 'Bash', input: { command } });
    const use = sessionTokenUse([
      line('req_1', [bash('t1', TEXT)]), line('req_1', [{ type: 'tool_use', id: 't2', name: 'Read', input: { file_path: 'a.ts' } }]),
      line('req_2', [{ type: 'tool_use', id: 't3', name: 'Read', input: { file_path: 'a.ts' } }, bash('t4', TEXT)]),
      line('req_3', [bash('t5', 'npm test')]), line('req_4', [{ type: 'text', text: TEXT }]),
    ].join('\n'));
    const hashes = (use.calls ?? []).map((c) => c.toolHash);
    expect(hashes[0]).toMatch(/^[0-9a-f]{16}$/);
    // The same tool uses, in another order and on other lines, have the same hash; another input another; no tool use, none.
    expect(hashes[1]).toBe(hashes[0]);
    expect(hashes[2]).toMatch(/^[0-9a-f]{16}$/);
    expect(hashes[2]).not.toBe(hashes[0]);
    expect(hashes[3]).toBeUndefined();
    expect(JSON.stringify(use)).not.toContain('hunter2');
    const e = usageEvent({ id: 'r1', model: 'claude-opus-5-5', input: 1, output: 0, cacheRead: 0, cacheWrite: 0, toolHash: hashes[0] }, AT);
    expect(e?.toolHash).toBe(hashes[0]);
    expect(usageEvent({ id: 'r1', model: 'claude-opus-5-5', input: 1, output: 0, cacheRead: 0, cacheWrite: 0, toolHash: TEXT }, AT)).not.toHaveProperty('toolHash');
  });

  it('gives the first call after a person\'s or the hopper\'s prompt a prompt hash of its text, never the text (issue #3023 part 23)', () => {
    const user = (content: unknown, o: object = {}): string => JSON.stringify({ type: 'user', timestamp: '2026-12-02T09:00:00.000Z', message: { role: 'user', content }, ...o });
    const reply = (request: string): string => JSON.stringify({ type: 'assistant', requestId: request, timestamp: '2026-12-02T09:00:01.000Z', message: { id: `m-${request}`, model: 'claude-opus-5-5', content: [{ type: 'text', text: 'ok' }], usage: { input_tokens: 1, output_tokens: 2 } } });
    const use = sessionTokenUse([
      user(TEXT), reply('req_1'), reply('req_1'), reply('req_2'),
      user([{ type: 'tool_result', tool_use_id: 't1', content: TEXT }]), reply('req_3'),
      user([{ type: 'text', text: `  ${TEXT}\n` }]), reply('req_4'),
      user('Another prompt'), reply('req_5'),
      user('A note the agent added', { isMeta: true }), reply('req_6'),
    ].join('\n'));
    const hashes = (use.calls ?? []).map((c) => c.promptHash);
    // The first call after each prompt has its hash; a call the agent made on its own, or after a tool result or its own note, none.
    expect(hashes[0]).toMatch(/^[0-9a-f]{16}$/);
    expect(hashes[1]).toBeUndefined();
    expect(hashes[2]).toBeUndefined();
    // The same text, as a text block and with space around it, has the same hash; another text another.
    expect(hashes[3]).toBe(hashes[0]);
    expect(hashes[4]).toMatch(/^[0-9a-f]{16}$/);
    expect(hashes[4]).not.toBe(hashes[0]);
    expect(hashes[5]).toBeUndefined();
    expect(JSON.stringify(use)).not.toContain('hunter2');
    const e = usageEvent({ id: 'r1', model: 'claude-opus-5-5', input: 1, output: 0, cacheRead: 0, cacheWrite: 0, promptHash: hashes[0] }, AT);
    expect(e?.promptHash).toBe(hashes[0]);
    expect(usageEvent({ id: 'r1', model: 'claude-opus-5-5', input: 1, output: 0, cacheRead: 0, cacheWrite: 0, promptHash: TEXT }, AT)).not.toHaveProperty('promptHash');
  });

  it('keeps identifiers only: a value with text in it is dropped, and a call with no id or model is no event', () => {
    expect(ident('claude-opus-5-5[1m]')).toBe('claude-opus-5-5[1m]');
    expect(ident('req_011CV@x/y:z')).toBe('req_011CV@x/y:z');
    expect(ident(TEXT)).toBeUndefined();
    expect(ident('x'.repeat(201))).toBeUndefined();
    const e = usageEvent({ id: 'r1', model: 'claude-opus-5-5', turn: TEXT, at: TEXT, input: 1, output: 0, cacheRead: 0, cacheWrite: 0 }, { ...AT, account: TEXT, requestedModel: TEXT });
    expect(e).toEqual({ id: 'r1', model: 'claude-opus-5-5', input: 1, output: 0, cacheRead: 0, cacheWrite: 0, ...AT } satisfies UsageEvent);
    expect(usageEvent({ id: TEXT, model: 'claude-opus-5-5', input: 1, output: 0, cacheRead: 0, cacheWrite: 0 }, AT)).toBeUndefined();
    // An event keeps no cost: the hopper keeps only what the harness reports.
    expect(usageEvent({ id: 'r2', model: 'gpt-9', input: 1, output: 0, cacheRead: 0, cacheWrite: 0 }, AT)).not.toHaveProperty('costUsd');
  });

  it('takes a Claude call\'s speed from its session log', () => {
    const line = JSON.stringify({ type: 'assistant', requestId: 'req_1', timestamp: '2026-12-02T09:00:00.000Z', message: { id: 'm1', model: 'claude-opus-5-5', usage: { input_tokens: 1, output_tokens: 2, speed: 'fast' } } });
    expect(sessionTokenUse(line).calls?.[0]).toMatchObject({ id: 'req_1', speed: 'fast' });
    expect(usageEvent(sessionTokenUse(line).calls![0]!, AT)).toMatchObject({ speed: 'fast', input: 1, output: 2 });
  });

  it('meters an executor by the harness adapter its plugin declares (part 7), and says why another is not', () => {
    expect(meteringOf('herdr-claude', LOG)).toEqual({ metered: true, harness: 'claude-code', sources: ['log'] });
    expect(meteringOf('codex', { harness: 'codex', sources: ['print'] })).toEqual({ metered: true, harness: 'codex', sources: ['print'] });
    // A custom executor plugin's own harness is metered as a built-in's is.
    expect(meteringOf('my-agent', { harness: 'my-agent', sources: ['print'] })).toEqual({ metered: true, harness: 'my-agent', sources: ['print'] });
    expect(meteringOf('command', undefined)).toEqual({ metered: false, why: 'no harness adapter reads the command executor yet' });
    expect(meteringOf(undefined, undefined)).toEqual({ metered: false, why: 'its executor is not configured now' });
  });

  it('checks a declared harness adapter: a harness name, and sources the adapter reads itself (part 7)', () => {
    expect(harnessAdapterProblem({ harness: 'my-agent', sources: ['print'] })).toBeUndefined();
    expect(harnessAdapterProblem({ harness: 'claude-code', sources: ['log', 'print'] })).toBeUndefined();
    expect(harnessAdapterProblem({ harness: 'My Agent', sources: ['print'] })).toMatch(/harness/);
    expect(harnessAdapterProblem({ harness: 'x'.repeat(65), sources: ['print'] })).toMatch(/harness/);
    // The receiver is the hopper's, never a plugin's to claim.
    expect(harnessAdapterProblem({ harness: 'my-agent', sources: ['otel'] })).toMatch(/sources/);
    expect(harnessAdapterProblem({ harness: 'my-agent', sources: [] })).toMatch(/sources/);
    expect(harnessAdapterProblem('my-agent')).toMatch(/object/);
    expect(isHarness('opencode')).toBe(true);
    expect(isHarness(TEXT)).toBe(false);
  });

  it('keeps no event whose harness is not a harness name', () => {
    expect(usageEvent({ id: 'r', model: 'claude-opus-5-5', input: 1, output: 0, cacheRead: 0, cacheWrite: 0 }, { ...AT, harness: TEXT })).toBeUndefined();
    expect(usageEvent({ id: 'r', model: 'claude-opus-5-5', input: 1, output: 0, cacheRead: 0, cacheWrite: 0 }, { ...AT, harness: 'my-agent' })?.harness).toBe('my-agent');
  });

  it('names the model a harness did not name: the one asked for, its provider split off, else the harness\'s default', () => {
    expect(modelNamed('opencode', 'anthropic/claude-sonnet-4-5')).toEqual({ model: 'claude-sonnet-4-5', provider: 'anthropic' });
    expect(modelNamed('codex', 'gpt-5.5')).toEqual({ model: 'gpt-5.5' });
    expect(modelNamed('codex', undefined)).toEqual({ model: 'codex:default' });
  });

  it('keeps a call\'s own provider over its harness\'s', () => {
    const at = { jobId: 'j', session: 's', harness: 'omp', source: 'print', readAt: '2026-12-02T00:00:00.000Z', provider: 'anthropic' } as const;
    expect(usageEvent({ id: 'r', model: 'fake-1', provider: 'fake', input: 1, output: 1, cacheRead: 0, cacheWrite: 0 }, at)?.provider).toBe('fake');
    expect(usageEvent({ id: 'r', model: 'fake-1', input: 1, output: 1, cacheRead: 0, cacheWrite: 0 }, at)?.provider).toBe('anthropic');
  });

  it('keeps the service tier a Claude session log or print-mode answer reports (issue #3020 part 6), an identifier only', () => {
    const line = (tier: unknown, id: string): string => JSON.stringify({ type: 'assistant', requestId: id, message: { id, model: 'claude-opus-5-5', usage: { input_tokens: 1, output_tokens: 2, service_tier: tier } } });
    const log = sessionTokenUse([line('priority', 'r1'), line(undefined, 'r3')].join('\n'));
    expect(log.calls?.map((c) => c.serviceTier)).toEqual(['priority', undefined]);
    const print = printTurnTokenUse({ uuid: 'u', usage: { service_tier: 'standard' }, modelUsage: { 'claude-opus-5-5': { inputTokens: 1, outputTokens: 1 } } }, { first: '2026-12-02T09:00:00.000Z', last: '2026-12-02T09:01:00.000Z' });
    expect(print?.calls?.[0]?.serviceTier).toBe('standard');
    expect(usageEvent({ id: 'r', model: 'claude-opus-5-5', serviceTier: 'priority', input: 1, output: 0, cacheRead: 0, cacheWrite: 0 }, AT)?.serviceTier).toBe('priority');
    expect(usageEvent({ id: 'r', model: 'claude-opus-5-5', serviceTier: TEXT, input: 1, output: 0, cacheRead: 0, cacheWrite: 0 }, AT)).not.toHaveProperty('serviceTier');
  });

  it('takes the model routing chose over the payload\'s', () => {
    expect(requestedModelOf({ spec: { payload: { model: 'sonnet' } } })).toBe('sonnet');
    expect(requestedModelOf({ spec: { modelRoute: { model: 'claude-opus-5-5' }, payload: { model: 'sonnet' } } })).toBe('claude-opus-5-5');
    expect(requestedModelOf({ spec: { modelRoute: { model: '' }, payload: {} } })).toBeUndefined();
  });

  it('keeps the usage events of every harness for 90 days unless an admin says otherwise (part 3)', () => {
    expect(DEFAULT_USAGE_EVENT_SETTINGS).toEqual({ off: [], retentionDays: 90, receiver: [], proxy: [] });
    expect(usageEventSettingsOf(undefined)).toEqual({ off: [], retentionDays: 90, receiver: [], proxy: [] });
    expect(usageEventSettingsOf({ retentionDays: 7 })).toEqual({ off: [], retentionDays: 7, receiver: [], proxy: [] });
    // A custom plugin's harness may be off; a value that is no harness name is dropped (part 7).
    expect(usageEventSettingsOf({ off: ['codex', 'my-agent', 'Not a harness'] })).toEqual({ off: ['codex', 'my-agent'], retentionDays: 90, receiver: [], proxy: [] });
    expect(retentionCut({ off: [], retentionDays: 30, receiver: [], proxy: [] }, new Date('2026-12-02T10:00:00.000Z'))).toBe('2026-11-02T10:00:00.000Z');
  });

  it('says a harness whose usage events an admin turned off is unmetered, and why', () => {
    expect(meteringOf('codex', PRINT('codex'), { off: ['codex'], retentionDays: 90, receiver: [], proxy: [] })).toEqual({ metered: false, why: 'usage events are off for the codex harness in Settings' });
    expect(meteringOf('herdr-claude', LOG, { off: ['codex'], retentionDays: 90, receiver: [], proxy: [] })).toEqual({ metered: true, harness: 'claude-code', sources: ['log'] });
  });

  it('adds the receiver to the sources of a herdr-claude job when an admin turned it on for Claude Code (part 4)', () => {
    const on = { off: [], retentionDays: 90, receiver: ['claude-code' as const], proxy: [] };
    expect(meteringOf('herdr-claude', LOG, on)).toEqual({ metered: true, harness: 'claude-code', sources: ['log', 'otel'] });
    // Print mode keeps its answer: its Claude is not pointed at the receiver.
    expect(meteringOf('claude', PRINT('claude-code'), on)).toEqual({ metered: true, harness: 'claude-code', sources: ['print'] });
    // A harness the receiver does not read yet is dropped from the list.
    expect(usageEventSettingsOf({ receiver: ['claude-code', 'opencode' as never] })).toEqual({ off: [], retentionDays: 90, receiver: ['claude-code'], proxy: [] });
  });

  it('adds the receiver to the sources of a codex job when an admin turned it on for codex (part 5)', () => {
    const on = { off: [], retentionDays: 90, receiver: ['codex' as const], proxy: [] };
    expect(meteringOf('codex', PRINT('codex'), on)).toEqual({ metered: true, harness: 'codex', sources: ['print', 'otel'] });
    expect(meteringOf('herdr-claude', LOG, on)).toEqual({ metered: true, harness: 'claude-code', sources: ['log'] });
    expect(meteringOf('opencode', PRINT('opencode'), on)).toEqual({ metered: true, harness: 'opencode', sources: ['print'] });
    // The receiver reads the built-in executors it sets up, never a custom plugin's that names the same harness.
    expect(meteringOf('my-codex', PRINT('codex'), on)).toEqual({ metered: true, harness: 'codex', sources: ['print'] });
  });

  it('adds the model proxy to the sources of an opencode job when an admin turned it on for opencode (issue #3108)', () => {
    const on = { off: [], retentionDays: 90, receiver: [], proxy: ['opencode' as const] };
    expect(meteringOf('opencode', PRINT('opencode'), on)).toEqual({ metered: true, harness: 'opencode', sources: ['print', 'proxy'] });
    expect(meteringOf('codex', PRINT('codex'), on)).toEqual({ metered: true, harness: 'codex', sources: ['print'] });
    // Off by default; a harness the proxy does not carry is dropped.
    expect(usageEventSettingsOf({ proxy: ['opencode', 'cursor-agent' as never] }).proxy).toEqual(['opencode']);
    expect(usageEventSettingsOf(undefined).proxy).toEqual([]);
  });
});
