// The dialogue of a call the model proxy carried (issue #3319 part 3): the request's new input as the prompt, and the
// model's text and tool calls as the answer, for Anthropic's Messages API and OpenAI's Responses and Chat Completions APIs.
import { describe, expect, it } from 'vitest';
import { proxiedAnswer, proxiedPrompt } from '../../src/domain/model-proxy-dialogue.ts';

const sse = (events: (Record<string, unknown> & { type?: string })[]) => events.map((e) => `${e.type ? `event: ${e.type}\n` : ''}data: ${JSON.stringify(e)}\n\n`).join('');
const json = (v: unknown): Buffer => Buffer.from(JSON.stringify(v));

describe('proxiedPrompt', () => {
  it('reads the last message of an Anthropic request: its text, or the tool results it sends back', () => {
    expect(proxiedPrompt(json({ model: 'm', system: 'Be brief.', messages: [{ role: 'user', content: 'old' }, { role: 'user', content: 'Fix the parser.' }] }))).toBe('Fix the parser.');
    const results = { role: 'user', content: [{ type: 'tool_result', tool_use_id: 't1', content: [{ type: 'text', text: 'exit 0' }] }, { type: 'text', text: 'Go on.' }] };
    expect(proxiedPrompt(json({ messages: [results] }))).toBe('[tool result] exit 0\nGo on.');
  });

  it('reads an OpenAI Responses input (a string, a message, a function output) and a Chat Completions message', () => {
    expect(proxiedPrompt(json({ input: 'List the files.' }))).toBe('List the files.');
    expect(proxiedPrompt(json({ input: [{ type: 'message', role: 'user', content: [{ type: 'input_text', text: 'Run the tests.' }] }] }))).toBe('Run the tests.');
    expect(proxiedPrompt(json({ input: [{ type: 'function_call_output', call_id: 'c1', output: '3 passed' }] }))).toBe('[tool result] 3 passed');
    expect(proxiedPrompt(json({ messages: [{ role: 'user', content: 'Hello.' }] }))).toBe('Hello.');
  });

  it('is empty for a body it does not read', () => {
    expect(proxiedPrompt(undefined)).toBe('');
    expect(proxiedPrompt(Buffer.from('not json'))).toBe('');
  });
});

describe('proxiedAnswer', () => {
  it('reads an Anthropic stream: its text and its tool use with the input streamed', () => {
    const body = sse([
      { type: 'message_start', message: { id: 'msg_1', model: 'm', content: [] } },
      { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } },
      { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'I will ' } },
      { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'run it.' } },
      { type: 'content_block_start', index: 1, content_block: { type: 'tool_use', id: 'toolu_1', name: 'shell', input: {} } },
      { type: 'content_block_delta', index: 1, delta: { type: 'input_json_delta', partial_json: '{"cmd":' } },
      { type: 'content_block_delta', index: 1, delta: { type: 'input_json_delta', partial_json: '"ls"}' } },
      { type: 'message_stop' },
    ]);
    expect(proxiedAnswer('anthropic', body)).toEqual([
      { kind: 'text', text: 'I will run it.' },
      { kind: 'tool', id: 'toolu_1', name: 'shell', title: 'shell', input: '{"cmd":"ls"}' },
    ]);
  });

  it('reads an Anthropic message that is not streamed', () => {
    const body = JSON.stringify({ type: 'message', id: 'm', content: [{ type: 'text', text: 'Done.' }, { type: 'tool_use', id: 't', name: 'read', input: { path: 'a' } }] });
    expect(proxiedAnswer('anthropic', body)).toEqual([{ kind: 'text', text: 'Done.' }, { kind: 'tool', id: 't', name: 'read', title: 'read', input: '{"path":"a"}' }]);
  });

  it('reads an OpenAI Responses stream from its completed response, and its text deltas when none completed', () => {
    const done = sse([
      { type: 'response.output_text.delta', delta: 'Do' },
      { type: 'response.completed', response: { id: 'r', object: 'response', output: [
        { type: 'message', content: [{ type: 'output_text', text: 'Done.' }] }, { type: 'function_call', call_id: 'c1', name: 'shell', arguments: '{"cmd":"ls"}' },
      ] } },
    ]);
    expect(proxiedAnswer('openai', done)).toEqual([{ kind: 'text', text: 'Done.' }, { kind: 'tool', id: 'c1', name: 'shell', title: 'shell', input: '{"cmd":"ls"}' }]);
    expect(proxiedAnswer('openai', sse([{ type: 'response.output_text.delta', delta: 'Half' }, { type: 'response.output_text.delta', delta: ' an answer' }]))).toEqual([{ kind: 'text', text: 'Half an answer' }]);
  });

  it('reads a Chat Completions stream: its content and its tool calls by index', () => {
    const body = sse([
      { object: 'chat.completion.chunk', choices: [{ delta: { content: 'Hi' } }] },
      { object: 'chat.completion.chunk', choices: [{ delta: { tool_calls: [{ index: 0, id: 'call_1', function: { name: 'shell', arguments: '{"cmd"' } }] } }] },
      { object: 'chat.completion.chunk', choices: [{ delta: { tool_calls: [{ index: 0, function: { arguments: ':"ls"}' } }] } }] },
    ]);
    expect(proxiedAnswer('openai', body)).toEqual([{ kind: 'text', text: 'Hi' }, { kind: 'tool', id: 'call_1', name: 'shell', title: 'shell', input: '{"cmd":"ls"}' }]);
  });

  it('is empty for an answer it does not read', () => {
    expect(proxiedAnswer('anthropic', 'gateway error')).toEqual([]);
  });
});
