// The OpenTelemetry receiver's reading (issue #3019 part 4): Claude Code's `claude_code.api_request` and `api_error` log
// records, as its OTLP exporter sends them over HTTP as JSON (the shape Claude Code 2.1 sent against the fake model server),
// become model calls. Counts and identifiers only: no attribute that holds text gets into a call.
import { describe, expect, it } from 'vitest';
import { otlpUsageCalls } from '../../src/domain/otel-usage.ts';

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
    expect(otlpUsageCalls(body([record('api_request', REQUEST)], 'codex'))).toEqual([]);
    expect(otlpUsageCalls({ resourceLogs: 'no' })).toEqual([]);
    expect(otlpUsageCalls(null)).toEqual([]);
  });

  it('keeps no text: a model or a session with spaces is no identifier, so no call', () => {
    const text = record('api_request', [...REQUEST.filter((a) => a.key !== 'model'), s('model', 'the prompt text')]);
    expect(otlpUsageCalls(body([text]))).toEqual([]);
  });
});
