// The model proxy's reading (issue #3108): one provider answer is one model call, counts and identifiers only; the sign-ins
// it carries; the job's variables.
import { describe, expect, it } from 'vitest';
import { modelProxyVars, proxiedCall, signInProblem } from '../../src/domain/model-proxy.ts';
import { opencodeProxyConfig, printModelProxy } from '../../src/executors/print-model-proxy.ts';

const PROMPT = 'the prompt text of the job';
const ANSWER = 'the answer text of the model';
const AT = '2026-12-03T08:00:00.000Z';
const sse = (events: (Record<string, unknown> & { type: string })[]) => events.map((e) => `event: ${e.type}\ndata: ${JSON.stringify(e)}\n\n`).join('');

describe('proxiedCall', () => {
  it('reads an Anthropic stream: id, served model, tokens, the one-hour cache write and tool uses', () => {
    const body = sse([
      { type: 'message_start', message: { id: 'msg_1', type: 'message', role: 'assistant', model: 'claude-sonnet-4-5-20250929', content: [], usage: { input_tokens: 10, output_tokens: 1, cache_read_input_tokens: 500, cache_creation_input_tokens: 40, cache_creation: { ephemeral_1h_input_tokens: 30 } } } },
      { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } },
      { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: ANSWER } },
      { type: 'content_block_start', index: 1, content_block: { type: 'tool_use', id: 'toolu_1', name: 'shell', input: {} } },
      { type: 'message_delta', delta: { stop_reason: 'tool_use' }, usage: { output_tokens: 77 } },
      { type: 'message_stop' },
    ]);
    const call = proxiedCall('anthropic', { status: 200, body, at: AT, durationMs: 1234.4, requestedModel: 'claude-sonnet-4-5' });
    expect(call).toEqual({ id: 'msg_1', model: 'claude-sonnet-4-5-20250929', input: 10, output: 77, cacheRead: 500, cacheWrite: 40, cacheWrite1h: 30, toolCalls: 1, provider: 'anthropic', at: AT, durationMs: 1234 });
    expect(JSON.stringify(call)).not.toContain(ANSWER);
  });

  it('reads an Anthropic message that is not streamed', () => {
    const body = JSON.stringify({ id: 'msg_2', type: 'message', model: 'claude-haiku-4-5', content: [{ type: 'text', text: ANSWER }], usage: { input_tokens: 3, output_tokens: 4 } });
    expect(proxiedCall('anthropic', { status: 200, body, at: AT, durationMs: 5 })).toMatchObject({ id: 'msg_2', model: 'claude-haiku-4-5', input: 3, output: 4, cacheRead: 0, cacheWrite: 0 });
  });

  it('reads an OpenAI Responses stream: the cached part out of the input, the reasoning, the tool calls', () => {
    const response = (status: string, extra: object) => ({ id: 'resp_1', object: 'response', model: 'gpt-5.5-2026-11-01', status, ...extra });
    const body = sse([
      { type: 'response.created', response: response('in_progress', { output: [] }) },
      { type: 'response.output_text.delta', delta: ANSWER },
      { type: 'response.completed', response: response('completed', {
        output: [{ type: 'message', content: [{ type: 'output_text', text: ANSWER }] }, { type: 'function_call', id: 'fc_1', name: 'shell', arguments: PROMPT }],
        usage: { input_tokens: 100, input_tokens_details: { cached_tokens: 60 }, output_tokens: 20, output_tokens_details: { reasoning_tokens: 5 } },
      }) },
    ]);
    const call = proxiedCall('openai', { status: 200, body, at: AT, durationMs: 10 });
    expect(call).toEqual({ id: 'resp_1', model: 'gpt-5.5-2026-11-01', input: 40, output: 20, cacheRead: 60, cacheWrite: 0, reasoning: 5, toolCalls: 1, provider: 'openai', at: AT, durationMs: 10 });
    expect(JSON.stringify(call)).not.toMatch(/prompt text|answer text/);
  });

  it('reads an OpenAI Chat Completions stream, its usage on the last chunk', () => {
    const chunk = (extra: object) => ({ id: 'chatcmpl-1', object: 'chat.completion.chunk', model: 'gpt-4.1-mini', choices: [], ...extra });
    const body = [
      chunk({ choices: [{ index: 0, delta: { content: ANSWER } }] }),
      chunk({ choices: [{ index: 0, delta: { tool_calls: [{ index: 0, id: 'call_1', function: { name: 'shell', arguments: '' } }] } }] }),
      chunk({ usage: { prompt_tokens: 50, completion_tokens: 9, prompt_tokens_details: { cached_tokens: 10 } } }),
    ].map((c) => `data: ${JSON.stringify(c)}\n\n`).join('') + 'data: [DONE]\n\n';
    expect(proxiedCall('openai', { status: 200, body, at: AT, durationMs: 1 })).toMatchObject({ id: 'chatcmpl-1', model: 'gpt-4.1-mini', input: 40, output: 9, cacheRead: 10, toolCalls: 1 });
  });

  it('keeps a refused call as a failed call with no tokens, by the request id header and the model asked for', () => {
    const body = JSON.stringify({ type: 'error', error: { type: 'overloaded_error', message: ANSWER } });
    expect(proxiedCall('anthropic', { status: 529, body, requestId: 'req_9', requestedModel: 'claude-opus-5-5', at: AT, durationMs: 3 }))
      .toEqual({ id: 'req_9', model: 'claude-opus-5-5', input: 0, output: 0, cacheRead: 0, cacheWrite: 0, status: 'error', provider: 'anthropic', at: AT, durationMs: 3 });
    expect(proxiedCall('anthropic', { status: 529, body, at: AT, durationMs: 3 })).toBeUndefined();
  });

  it('reads no call from an answer with no id or no model, or from text', () => {
    expect(proxiedCall('openai', { status: 200, body: ANSWER, at: AT, durationMs: 1 })).toBeUndefined();
    expect(proxiedCall('openai', { status: 200, body: JSON.stringify({ object: 'response', model: 'gpt-5.5' }), at: AT, durationMs: 1 })).toBeUndefined();
    // A model "name" that is text is no identifier: no call.
    expect(proxiedCall('anthropic', { status: 200, body: JSON.stringify({ id: 'msg_3', type: 'message', model: PROMPT, usage: {} }), at: AT, durationMs: 1 })).toBeUndefined();
  });
});

describe('the sign-ins the proxy carries', () => {
  it('carries an API key, never a subscription sign-in', () => {
    expect(signInProblem('anthropic', { 'x-api-key': 'sk-ant-api03-x' })).toBeUndefined();
    expect(signInProblem('anthropic', { authorization: 'Bearer sk-ant-oat01-x' })).toMatch(/never a subscription sign-in/);
    expect(signInProblem('anthropic', {})).toMatch(/no Anthropic API key/);
    expect(signInProblem('openai', { authorization: 'Bearer sk-proj-x' })).toBeUndefined();
    expect(signInProblem('openai', { authorization: 'Bearer eyJhbGciOi.x.y' })).toMatch(/never a ChatGPT sign-in/);
    expect(signInProblem('openai', {})).toMatch(/no OpenAI API key/);
  });
});

describe('the job side', () => {
  it('gives a job the proxy URL only while the proxy is on for a harness', () => {
    expect(modelProxyVars('http://hopper.test:7000/', [])).toEqual({});
    expect(modelProxyVars('http://hopper.test:7000/', ['opencode'])).toEqual({ HOPPER_MODEL_PROXY_URL: 'http://hopper.test:7000/job/model', HOPPER_MODEL_PROXY_HARNESSES: 'opencode' });
  });

  it('points an opencode turn\'s two providers at the proxy, the token read from the token file, the payload\'s config kept', () => {
    const env = { HOPPER_MODEL_PROXY_URL: 'http://hopper.test/job/model', HOPPER_MODEL_PROXY_HARNESSES: 'opencode' };
    expect(printModelProxy('codex', env)).toBeUndefined();
    expect(printModelProxy('opencode', { ...env, HOPPER_MODEL_PROXY_HARNESSES: 'other' })).toBeUndefined();
    const given = JSON.stringify({ permission: { bash: 'allow' }, provider: { openai: { models: { 'fake-1': { name: 'fake-1' } }, options: { apiKey: 'k', headers: { 'x-a': '1' } } } } });
    const p = printModelProxy('opencode', env, { OPENCODE_CONFIG_CONTENT: given })!;
    expect(p.exec.slice(0, 2)).toEqual(['sh', '-c']);
    expect(p.exec[2]).toBe('HOPPER_MODEL_PROXY_TOKEN="$(cat "$HOPPER_TOKEN_FILE")" exec "$@"');
    expect(JSON.parse(p.env.OPENCODE_CONFIG_CONTENT!)).toEqual({
      permission: { bash: 'allow' },
      provider: {
        openai: { models: { 'fake-1': { name: 'fake-1' } }, options: { apiKey: 'k', baseURL: 'http://hopper.test/job/model/openai/v1', headers: { 'x-a': '1', 'x-hopper-job-token': '{env:HOPPER_MODEL_PROXY_TOKEN}' } } },
        anthropic: { options: { baseURL: 'http://hopper.test/job/model/anthropic/v1', headers: { 'x-hopper-job-token': '{env:HOPPER_MODEL_PROXY_TOKEN}' } } },
      },
    });
    expect(JSON.parse(opencodeProxyConfig('http://h/job/model', 'not json')).provider.anthropic.options.baseURL).toBe('http://h/job/model/anthropic/v1');
  });
});
