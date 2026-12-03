// The OpenTelemetry receiver's reading (issue #3019 part 4): Claude Code's `claude_code.api_request` and `api_error` log
// records, as its OTLP exporter sends them over HTTP as JSON (the shape Claude Code 2.1 sent against the fake model server),
// become model calls; and (part 5) codex's `codex.sse_event` of kind `response.completed` and its failed `codex.api_request`
// (the shape codex-cli 0.173 `exec` sent against the fake model server). Counts and identifiers only: no attribute that
// holds text gets into a call.
import { describe, expect, it } from 'vitest';
import { otlpUsageCalls } from '../../src/domain/otel-usage.ts';
import { toolHashOf } from '../../src/domain/token-usage.ts';

const s = (key: string, v: string) => ({ key, value: { stringValue: v } });
const n = (key: string, v: number) => ({ key, value: { intValue: v } });
const d = (key: string, v: number) => ({ key, value: { doubleValue: v } });
const record = (name: string, attributes: object[]) => ({
  timeUnixNano: '1796264374569000000', body: { stringValue: `claude_code.${name}` },
  attributes: [s('session.id', 'sess-1'), s('event.name', name), s('event.timestamp', '2026-12-03T02:19:34.569Z'), n('event.sequence', 7), s('prompt.id', 'prompt-1'), ...attributes],
});
const body = (records: object[], service = 'claude-code') => ({
  resourceLogs: [{ resource: { attributes: [s('service.name', service), s('service.version', '2.1.334')] }, scopeLogs: [{ scope: { name: 'com.anthropic.claude_code.events' }, logRecords: records }] }],
});
const REQUEST = [
  s('request_id', 'req_011abc'), s('model', 'claude-opus-5-5'), n('input_tokens', 10), n('output_tokens', 100), n('cache_read_tokens', 1000), n('cache_creation_tokens', 500),
  n('cache_creation_5m_tokens', 400), n('cache_creation_1h_tokens', 100), d('cost_usd', 0.0123), n('duration_ms', 1300), s('speed', 'fast'), s('effort', 'high'), s('query_source', 'sdk'),
];

describe('otlpUsageCalls', () => {
  it('reads an api_request as one model call of its session, with its request id, tokens, time, turn, effort and speed', () => {
    expect(otlpUsageCalls(body([record('api_request', REQUEST)]))).toEqual([{
      harness: 'claude-code', session: 'sess-1', effort: 'high', speed: 'fast',
      call: { id: 'req_011abc', model: 'claude-opus-5-5', at: '2026-12-03T02:19:34.569Z', turn: 'prompt-1', input: 10, output: 100, cacheRead: 1000, cacheWrite: 500, cacheWrite1h: 100, durationMs: 1300, status: 'ok' },
    }]);
  });

  it('reads an api_error as a failed call with no tokens, its retries the attempts before it', () => {
    const [got] = otlpUsageCalls(body([record('api_error', [s('request_id', 'req_err'), s('model', 'claude-opus-5-5'), s('error', 'Overloaded: the prompt text'), n('status_code', 529), n('duration_ms', 40), n('attempt', 3)])]));
    expect(got?.call).toEqual({ id: 'req_err', model: 'claude-opus-5-5', at: '2026-12-03T02:19:34.569Z', turn: 'prompt-1', input: 0, output: 0, cacheRead: 0, cacheWrite: 0, durationMs: 40, status: 'error', retries: 2 });
    expect(JSON.stringify(got)).not.toContain('Overloaded');
  });

  it('passes over every other record, a call with no request id, another service, and a body that is not OTLP', () => {
    const prompt = record('user_prompt', [s('prompt', 'the prompt text'), s('prompt_length', '8')]);
    const noId = record('api_request', REQUEST.filter((a) => a.key !== 'request_id'));
    expect(otlpUsageCalls(body([prompt, noId]))).toEqual([]);
    expect(otlpUsageCalls(body([record('api_request', REQUEST)], 'codex_exec'))).toEqual([]);
    expect(otlpUsageCalls({ resourceLogs: 'no' })).toEqual([]);
    expect(otlpUsageCalls(null)).toEqual([]);
  });

  it('keeps no text: a model or a session with spaces is no identifier, so no call', () => {
    const text = record('api_request', [...REQUEST.filter((a) => a.key !== 'model'), s('model', 'the prompt text')]);
    expect(otlpUsageCalls(body([text]))).toEqual([]);
  });
});

// codex-cli 0.173 `exec`: every record names its conversation (the thread `codex exec --json` prints), its model and its time.
const codexRecord = (name: string, attributes: object[], at = '2026-12-03T03:30:23.255Z') => ({
  timeUnixNano: '0', body: { stringValue: 'event otel/src/events/session_telemetry.rs:1189' },
  attributes: [s('event.name', name), ...attributes, s('event.timestamp', at), s('conversation.id', 'thread-1'), s('app.version', '0.173.0'), s('originator', 'codex_exec'),
    s('user.email', 'someone@example.com'), s('model', 'gpt-5.5'), s('slug', 'gpt-5.5')],
});
const codexBody = (records: object[]) => ({
  resourceLogs: [{ resource: { attributes: [s('service.name', 'codex_exec'), s('service.version', '0.173.0')] }, scopeLogs: [{ scope: { name: 'codex_otel.log_only' }, logRecords: records }] }],
});
const completed = (at: string, input: string) => codexRecord('codex.sse_event', [s('event.kind', 'response.completed'), s('input_token_count', input), s('output_token_count', '10'),
  s('cached_token_count', '4'), s('cache_write_token_count', '0'), s('reasoning_token_count', '3'), s('tool_token_count', '20')], at);

describe('otlpUsageCalls: codex', () => {
  it('reads each response.completed as one call of its conversation, the cache read out of the input, with the tool calls it asked for', () => {
    const got = otlpUsageCalls(codexBody([
      codexRecord('codex.user_prompt', [s('prompt_length', '6'), s('prompt', '[REDACTED]')]),
      codexRecord('codex.api_request', [s('duration_ms', '4'), s('http.response.status_code', '200'), s('attempt', '0')]),
      codexRecord('codex.sse_event', [s('event.kind', 'response.output_text.delta'), s('duration_ms', '0')]),
      completed('2026-12-03T03:30:23.255Z', '10'),
      codexRecord('codex.tool_decision', [s('tool_name', 'exec_command'), s('call_id', 'call_1')], '2026-12-03T03:30:23.261Z'),
      codexRecord('codex.tool_result', [s('tool_name', 'exec_command'), s('call_id', 'call_1'), s('success', 'true')], '2026-12-03T03:30:23.266Z'),
      completed('2026-12-03T03:30:23.273Z', '12'),
    ]));
    expect(got).toEqual([
      { harness: 'codex', session: 'thread-1', call: { id: 'thread-1@2026-12-03T03:30:23.255Z:r0', model: 'gpt-5.5', at: '2026-12-03T03:30:23.255Z', input: 6, output: 10, cacheRead: 4, cacheWrite: 0, reasoning: 3, toolCalls: 1, status: 'ok' } },
      { harness: 'codex', session: 'thread-1', call: { id: 'thread-1@2026-12-03T03:30:23.273Z:r0', model: 'gpt-5.5', at: '2026-12-03T03:30:23.273Z', input: 8, output: 10, cacheRead: 4, cacheWrite: 0, reasoning: 3, status: 'ok' } },
    ]);
    expect(JSON.stringify(got)).not.toContain('example.com');
  });

  // Issue #3023 part 34: the tool hash of a codex call, from each tool_result after it: the tool's name and its arguments,
  // as the print answer and the session log hash them. Only the hash is kept, never the arguments or the output.
  it('gives a call its tool hash from the tool results after it: each its name and its arguments, never its output', () => {
    const result = (id: string, args: string, at: string) => codexRecord('codex.tool_result', [s('tool_name', 'exec_command'), s('call_id', id), s('arguments', args), s('output', 'secret output'), s('success', 'true')], at);
    const got = otlpUsageCalls(codexBody([
      completed('2026-12-03T03:30:23.255Z', '10'),
      result('call_1', '{"cmd":"npm test"}', '2026-12-03T03:30:23.261Z'),
      result('call_2', '{"cmd":"ls"}', '2026-12-03T03:30:23.262Z'),
      completed('2026-12-03T03:30:23.273Z', '12'),
    ]));
    expect(got.map((c) => c.call.toolHash)).toEqual([toolHashOf(['exec_command\n{"cmd":"npm test"}', 'exec_command\n{"cmd":"ls"}']), undefined]);
    expect(JSON.stringify(got)).not.toContain('secret output');
    expect(JSON.stringify(got)).not.toContain('npm test');
  });

  it('two calls in the same millisecond keep two ids, the same in a batch sent again', () => {
    const batch = codexBody([completed('2026-12-03T03:30:23.255Z', '10'), completed('2026-12-03T03:30:23.255Z', '10')]);
    const ids = otlpUsageCalls(batch).map((c) => c.call.id);
    expect(ids).toEqual(['thread-1@2026-12-03T03:30:23.255Z:r0', 'thread-1@2026-12-03T03:30:23.255Z:r1']);
    expect(otlpUsageCalls(batch).map((c) => c.call.id)).toEqual(ids);
  });

  it('reads a failed api_request as a failed call with no tokens, its retries its attempt; its error text is not read', () => {
    const [got] = otlpUsageCalls(codexBody([codexRecord('codex.api_request', [s('duration_ms', '40'), s('http.response.status_code', '429'), s('attempt', '2'), s('error.message', 'the prompt text')])]));
    expect(got).toEqual({ harness: 'codex', session: 'thread-1', call: { id: 'thread-1@2026-12-03T03:30:23.255Z:e0', model: 'gpt-5.5', at: '2026-12-03T03:30:23.255Z', input: 0, output: 0, cacheRead: 0, cacheWrite: 0, durationMs: 40, status: 'error', retries: 2 } });
    expect(JSON.stringify(got)).not.toContain('prompt text');
  });

  it('passes over a record with no conversation, no model or no time', () => {
    const strip = (key: string) => ({ ...completed('2026-12-03T03:30:23.255Z', '10'), attributes: (completed('2026-12-03T03:30:23.255Z', '10').attributes as { key: string }[]).filter((a) => a.key !== key) });
    expect(otlpUsageCalls(codexBody([strip('conversation.id'), strip('model'), strip('event.timestamp')]))).toEqual([]);
  });
});
