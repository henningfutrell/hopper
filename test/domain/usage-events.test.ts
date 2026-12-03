// The usage events' pure part (issue #3019): the calls a Claude print-mode answer and a session log give, the identifiers
// an event may keep, and how an executor's jobs are metered.
import { describe, expect, it } from 'vitest';
import { printTurnTokenUse, sessionTokenUse } from '../../src/domain/token-usage.ts';
import { DEFAULT_USAGE_EVENT_SETTINGS, ident, meteringOf, modelNamed, requestedModelOf, retentionCut, usageEvent, usageEventSettingsOf, type UsageEvent } from '../../src/domain/usage-events.ts';

const AT = { jobId: 'j1', session: 's1', harness: 'claude-code', source: 'log', readAt: '2026-12-02T10:00:00.000Z' } as const;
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
    expect(use.calls).toEqual([{ id: 'req_1', model: 'claude-opus-5-5', at: '2026-12-02T09:00:00.000Z', input: 1, output: 2, cacheRead: 0, cacheWrite: 0, toolCalls: 2 }]);
  });

  it('keeps identifiers only: a value with text in it is dropped, and a call with no id or model is no event', () => {
    expect(ident('claude-opus-5-5[1m]')).toBe('claude-opus-5-5[1m]');
    expect(ident('req_011CV@x/y:z')).toBe('req_011CV@x/y:z');
    expect(ident(TEXT)).toBeUndefined();
    expect(ident('x'.repeat(201))).toBeUndefined();
    const e = usageEvent({ id: 'r1', model: 'claude-opus-5-5', turn: TEXT, at: TEXT, input: 1, output: 0, cacheRead: 0, cacheWrite: 0 }, { ...AT, account: TEXT, requestedModel: TEXT });
    expect(e).toEqual({ id: 'r1', model: 'claude-opus-5-5', input: 1, output: 0, cacheRead: 0, cacheWrite: 0, ...AT, costUsd: 4 / 1e6 } satisfies UsageEvent);
    expect(usageEvent({ id: TEXT, model: 'claude-opus-5-5', input: 1, output: 0, cacheRead: 0, cacheWrite: 0 }, AT)).toBeUndefined();
    // A model with no known price has no cost, not a cost of zero.
    expect(usageEvent({ id: 'r2', model: 'gpt-9', input: 1, output: 0, cacheRead: 0, cacheWrite: 0 }, AT)).not.toHaveProperty('costUsd');
  });

  it('meters the Claude, codex, opencode, omp and cursor-agent executors, and says why another is not', () => {
    expect(meteringOf('herdr-claude')).toEqual({ metered: true, harness: 'claude-code', sources: ['log'] });
    expect(meteringOf('claude')).toEqual({ metered: true, harness: 'claude-code', sources: ['print'] });
    expect(meteringOf('codex')).toEqual({ metered: true, harness: 'codex', sources: ['print'] });
    expect(meteringOf('opencode')).toEqual({ metered: true, harness: 'opencode', sources: ['print'] });
    expect(meteringOf('omp')).toEqual({ metered: true, harness: 'omp', sources: ['print'] });
    expect(meteringOf('cursor-agent')).toEqual({ metered: true, harness: 'cursor-agent', sources: ['print'] });
    expect(meteringOf('command')).toEqual({ metered: false, why: 'no harness adapter reads the command executor yet' });
    expect(meteringOf(undefined)).toEqual({ metered: false, why: 'its executor is not configured now' });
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
    expect(DEFAULT_USAGE_EVENT_SETTINGS).toEqual({ off: [], retentionDays: 90, receiver: [] });
    expect(usageEventSettingsOf(undefined)).toEqual({ off: [], retentionDays: 90, receiver: [] });
    expect(usageEventSettingsOf({ retentionDays: 7 })).toEqual({ off: [], retentionDays: 7, receiver: [] });
    // A harness the build no longer knows is dropped, not kept off.
    expect(usageEventSettingsOf({ off: ['codex', 'colour' as never] })).toEqual({ off: ['codex'], retentionDays: 90, receiver: [] });
    expect(retentionCut({ off: [], retentionDays: 30, receiver: [] }, new Date('2026-12-02T10:00:00.000Z'))).toBe('2026-11-02T10:00:00.000Z');
  });

  it('says a harness whose usage events an admin turned off is unmetered, and why', () => {
    expect(meteringOf('codex', { off: ['codex'], retentionDays: 90, receiver: [] })).toEqual({ metered: false, why: 'usage events are off for the codex harness in Settings' });
    expect(meteringOf('herdr-claude', { off: ['codex'], retentionDays: 90, receiver: [] })).toEqual({ metered: true, harness: 'claude-code', sources: ['log'] });
  });

  it('adds the receiver to the sources of a herdr-claude job when an admin turned it on for Claude Code (part 4)', () => {
    const on = { off: [], retentionDays: 90, receiver: ['claude-code' as const] };
    expect(meteringOf('herdr-claude', on)).toEqual({ metered: true, harness: 'claude-code', sources: ['log', 'otel'] });
    // Print mode keeps its answer: its Claude is not pointed at the receiver.
    expect(meteringOf('claude', on)).toEqual({ metered: true, harness: 'claude-code', sources: ['print'] });
    // A harness the receiver does not read yet is dropped from the list.
    expect(usageEventSettingsOf({ receiver: ['claude-code', 'opencode' as never] })).toEqual({ off: [], retentionDays: 90, receiver: ['claude-code'] });
  });

  it('adds the receiver to the sources of a codex job when an admin turned it on for codex (part 5)', () => {
    const on = { off: [], retentionDays: 90, receiver: ['codex' as const] };
    expect(meteringOf('codex', on)).toEqual({ metered: true, harness: 'codex', sources: ['print', 'otel'] });
    expect(meteringOf('herdr-claude', on)).toEqual({ metered: true, harness: 'claude-code', sources: ['log'] });
    expect(meteringOf('opencode', on)).toEqual({ metered: true, harness: 'opencode', sources: ['print'] });
  });
});
