// Issue #3019 part 2: the usage calls of a print-mode turn of codex, opencode and omp, read from the JSON events each CLI
// prints. The lines are the real CLIs' (codex-cli 0.160, opencode 2.1, omp 18.12, run against the fake model server),
// with the text fields shortened.
import { describe, expect, it } from 'vitest';
import { promptHashOf, toolHashOf } from '../../src/domain/token-usage.ts';
import { codexUsage, cursorUsage, ompUsage, opencodeUsage, withPromptHash } from '../../src/executors/print-usage.ts';

const AT = { first: '2026-12-02T10:00:00.000Z', last: '2026-12-02T10:00:09.000Z' };
const lines = (...l: unknown[]): string => `${l.map((x) => JSON.stringify(x)).join('\n')}\n`;

describe('codex usage', () => {
  const out = lines(
    { type: 'thread.started', thread_id: '01a238e7-2cda-70b1-bb28-d597fdf2f5d0' },
    { type: 'turn.started' },
    { type: 'item.completed', item: { id: 'item_1', type: 'command_execution', command: 'printf x', aggregated_output: '', exit_code: 0, status: 'completed' } },
    { type: 'item.completed', item: { id: 'item_2', type: 'agent_message', text: 'done' } },
    { type: 'turn.completed', usage: { input_tokens: 120, cached_input_tokens: 100, cache_write_input_tokens: 0, output_tokens: 30, reasoning_output_tokens: 5 } },
  );

  it('reads the turn\'s use as one call of the model the job asked for: the cached input out of the input', () => {
    const got = codexUsage(out, { ...AT, model: 'gpt-5.5' });
    expect(got?.session).toBe('01a238e7-2cda-70b1-bb28-d597fdf2f5d0');
    expect(got?.use.models).toEqual([{ model: 'gpt-5.5', turns: 1, input: 20, output: 30, cacheRead: 100, cacheWrite: 0 }]);
    expect(got?.use.calls).toEqual([{
      id: `01a238e7-2cda-70b1-bb28-d597fdf2f5d0@${AT.first}:0`, turn: `01a238e7-2cda-70b1-bb28-d597fdf2f5d0@${AT.first}`, at: AT.first, model: 'gpt-5.5',
      input: 20, output: 30, cacheRead: 100, cacheWrite: 0, reasoning: 5, toolCalls: 1, toolHash: toolHashOf(['command_execution\n{"command":"printf x"}']), status: 'ok',
    }]);
  });

  it('names codex\'s own default when the job asked for no model, and reads nothing from a turn with no tokens', () => {
    expect(codexUsage(out, AT)?.use.models[0]?.model).toBe('codex:default');
    expect(codexUsage(lines({ type: 'thread.started', thread_id: 't1' }, { type: 'turn.completed', usage: { input_tokens: 0, output_tokens: 0 } }), AT)).toBeUndefined();
    expect(codexUsage('not json\n', AT)).toBeUndefined();
  });

  it('counts a failed turn\'s tokens as an error call', () => {
    const got = codexUsage(lines({ type: 'thread.started', thread_id: 't1' }, { type: 'turn.failed', error: { message: 'x' }, usage: { input_tokens: 5, output_tokens: 1 } }), AT);
    expect(got?.use.calls?.[0]).toMatchObject({ status: 'error', input: 5, output: 1 });
  });
});

describe('opencode usage', () => {
  const s = 'ses_dc718d16affe1qlqXYBfkmP1m0';
  const out = lines(
    { type: 'step_start', timestamp: 1796251004972, sessionID: s, part: { id: 'prt_1', sessionID: s, messageID: 'msg_1', type: 'step-start' } },
    { type: 'tool_use', timestamp: 1796251005049, sessionID: s, part: { sessionID: s, messageID: 'msg_1', type: 'tool', id: 'call_fake10', tool: 'shell', state: { status: 'completed' } } },
    { type: 'step_finish', timestamp: 1796251005058, sessionID: s, part: { id: 'prt_2', sessionID: s, messageID: 'msg_1', type: 'step-finish', reason: 'tool-calls', cost: 0, tokens: { input: 10, output: 10, reasoning: 0, cache: { read: 0, write: 0 } } } },
    { type: 'text', timestamp: 1796251005075, sessionID: s, part: { id: 'prt_3', sessionID: s, messageID: 'msg_2', type: 'text', text: 'done' } },
    { type: 'step_finish', timestamp: 1796251005080, sessionID: s, part: { id: 'prt_4', sessionID: s, messageID: 'msg_2', type: 'step-finish', reason: 'stop', cost: 0, tokens: { input: 3, output: 4, reasoning: 2, cache: { read: 50, write: 6 } } } },
  );

  it('reads each step as one call, its provider from the model the job asked for, its reasoning counted in its output', () => {
    const got = opencodeUsage(out, { ...AT, model: 'anthropic/claude-sonnet-4-5' });
    expect(got?.session).toBe(s);
    expect(got?.use.models).toEqual([{ model: 'claude-sonnet-4-5', turns: 2, input: 13, output: 16, cacheRead: 50, cacheWrite: 6 }]);
    expect(got?.use.calls).toEqual([
      { id: 'prt_2', turn: 'msg_1', at: new Date(1796251005058).toISOString(), model: 'claude-sonnet-4-5', provider: 'anthropic', input: 10, output: 10, cacheRead: 0, cacheWrite: 0, toolCalls: 1, toolHash: toolHashOf(['shell\nnull']), status: 'ok' },
      { id: 'prt_4', turn: 'msg_2', at: new Date(1796251005080).toISOString(), model: 'claude-sonnet-4-5', provider: 'anthropic', input: 3, output: 6, cacheRead: 50, cacheWrite: 6, reasoning: 2, status: 'ok' },
    ]);
  });

  it('names opencode\'s own default when the job asked for no model', () => {
    expect(opencodeUsage(out, AT)?.use.models.map((m) => m.model)).toEqual(['opencode:default']);
  });
});

describe('omp usage', () => {
  const msg = (responseId: string, usage: Record<string, number>, extra: Record<string, unknown> = {}) => ({
    role: 'assistant', content: [{ type: 'toolCall', id: 'call_fake2', name: 'bash', arguments: { command: 'printf x' } }], api: 'openai-completions', provider: 'fake', model: 'fake-1',
    usage: { cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { total: 0 }, ...usage }, stopReason: 'toolUse', timestamp: 1796251066173, responseId, duration: 5.48, ...extra,
  });
  const out = lines(
    { type: 'session', version: 3, id: '01a238e8-1daa-7095-9dc7-ba8845c6e2f8', timestamp: '2026-12-02T22:37:45.770Z', cwd: '/w' },
    { type: 'agent_start' },
    { type: 'agent_end', messages: [
      { role: 'user', content: [{ type: 'text', text: 'Write greeting.txt.' }], timestamp: 1796251066129 },
      msg('chatcmpl_fake1', { input: 10, output: 10 }),
      { role: 'toolResult', toolCallId: 'call_fake2', toolName: 'bash', content: [{ type: 'text', text: '(no output)' }], isError: false, timestamp: 1796251066193 },
      msg('chatcmpl_fake3', { input: 7, output: 8, cacheRead: 90 }, { content: [{ type: 'text', text: 'done' }], stopReason: 'stop', model: 'fake-2' }),
    ] },
  );

  it('reads each assistant message as one call, with its own model, provider and response id', () => {
    const got = ompUsage(out, { ...AT, model: 'fake/fake-1' });
    expect(got?.session).toBe('01a238e8-1daa-7095-9dc7-ba8845c6e2f8');
    expect(got?.use.models).toEqual([
      { model: 'fake-1', turns: 1, input: 10, output: 10, cacheRead: 0, cacheWrite: 0 },
      { model: 'fake-2', turns: 1, input: 7, output: 8, cacheRead: 90, cacheWrite: 0 },
    ]);
    expect(got?.use.calls).toEqual([
      { id: 'chatcmpl_fake1', turn: `01a238e8-1daa-7095-9dc7-ba8845c6e2f8@${AT.first}`, at: new Date(1796251066173).toISOString(), model: 'fake-1', provider: 'fake', input: 10, output: 10, cacheRead: 0, cacheWrite: 0, durationMs: 5, toolCalls: 1, toolHash: toolHashOf(['bash\n{"command":"printf x"}']), status: 'ok' },
      { id: 'chatcmpl_fake3', turn: `01a238e8-1daa-7095-9dc7-ba8845c6e2f8@${AT.first}`, at: new Date(1796251066173).toISOString(), model: 'fake-2', provider: 'fake', input: 7, output: 8, cacheRead: 90, cacheWrite: 0, durationMs: 5, status: 'ok' },
    ]);
  });

  it('reads nothing from a turn with no session or no use', () => {
    expect(ompUsage(lines({ type: 'agent_end', messages: [msg('r', { input: 1, output: 1 })] }), AT)).toBeUndefined();
    expect(ompUsage(lines({ type: 'session', id: 's' }, { type: 'agent_end', messages: [{ role: 'assistant', content: [], stopReason: 'error' }] }), AT)).toBeUndefined();
  });
});

// Issue #3019 part 6: cursor-agent 2026.10 and later end `-p --output-format json` with one result whose `usage` is the
// turn's tokens (its `turnEnded`), the input with the cache reads and writes taken out already. The shape is from the CLI's
// own code (2026.10.16, 2026.11.05, 2026.11.22); it names no model.
describe('cursor-agent usage', () => {
  const result = (more: Record<string, unknown> = {}): string => `${JSON.stringify({
    type: 'result', subtype: 'success', is_error: false, duration_ms: 4100, duration_api_ms: 4100, result: 'done',
    session_id: '5f2c9a1e-0b7d-4c3e-9a51-2f1d6e8b7c40', request_id: 'b1e2c3d4-0000-4a5b-8c9d-112233445566',
    usage: { inputTokens: 40, outputTokens: 12, cacheReadTokens: 900, cacheWriteTokens: 30, reasoningTokens: 4 }, ...more,
  })}\n`;

  it('reads the turn\'s use as one call of the model the job asked for, its id the request id', () => {
    const got = cursorUsage(result(), { ...AT, model: 'sonnet-4.5' });
    expect(got?.session).toBe('5f2c9a1e-0b7d-4c3e-9a51-2f1d6e8b7c40');
    expect(got?.use.models).toEqual([{ model: 'sonnet-4.5', turns: 1, input: 40, output: 12, cacheRead: 900, cacheWrite: 30 }]);
    expect(got?.use.calls).toEqual([{
      id: 'b1e2c3d4-0000-4a5b-8c9d-112233445566', turn: 'b1e2c3d4-0000-4a5b-8c9d-112233445566', at: AT.first, model: 'sonnet-4.5',
      input: 40, output: 12, cacheRead: 900, cacheWrite: 30, reasoning: 4, durationMs: 4100, status: 'ok',
    }]);
  });

  it('names cursor-agent\'s own default when the job asked for no model, and ids a turn with no request id by its session and time', () => {
    const got = cursorUsage(result({ request_id: undefined }), AT);
    expect(got?.use.calls?.[0]).toMatchObject({ model: 'cursor-agent:default', id: `5f2c9a1e-0b7d-4c3e-9a51-2f1d6e8b7c40@${AT.first}` });
  });

  it('counts an error result\'s tokens as an error call, and reads nothing with no usage, no tokens, no session or no JSON', () => {
    expect(cursorUsage(result({ is_error: true, subtype: 'error' }), AT)?.use.calls?.[0]).toMatchObject({ status: 'error', input: 40 });
    expect(cursorUsage(result({ usage: undefined }), AT)).toBeUndefined();
    expect(cursorUsage(result({ usage: { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0 } }), AT)).toBeUndefined();
    expect(cursorUsage(result({ session_id: undefined }), AT)).toBeUndefined();
    expect(cursorUsage('Error: not signed in\n', AT)).toBeUndefined();
  });
});

// Issue #3019 part 8: `cursor-agent -p --output-format stream-json` prints one `usage` line of subtype `model_call` for
// each model call when CURSOR_EMIT_MODEL_CALL_USAGE=1 (cursor-agent 2026.11.05 and later), its `usage` as the result's
// (the cache out of `inputTokens`), and each `tool_call` line names its model call. The shapes are from the CLI's own code
// (2026.11.05, 2026.11.22).
describe('cursor-agent usage, one event per model call', () => {
  const SESSION = '5f2c9a1e-0b7d-4c3e-9a51-2f1d6e8b7c40';
  const T1 = Date.parse('2026-12-02T10:00:03.000Z'), T2 = Date.parse('2026-12-02T10:00:07.500Z');
  const tool = (call: string, subtype: string) => ({ type: 'tool_call', subtype, call_id: `t-${call}`, tool_call: { readToolCall: { args: { path: 'a.txt' } } }, model_call_id: call, session_id: SESSION, timestamp_ms: T1 });
  const usage = (call: string, at: number, u: Record<string, number>) => ({ type: 'usage', subtype: 'model_call', model_call_id: call, usage: u, session_id: SESSION, timestamp_ms: at });
  const result = { type: 'result', subtype: 'success', duration_ms: 9000, duration_api_ms: 9000, is_error: false, result: 'done', session_id: SESSION, request_id: 'req-1',
    usage: { inputTokens: 70, outputTokens: 20, cacheReadTokens: 1900, cacheWriteTokens: 30, reasoningTokens: 4 } };
  const stream = lines(
    { type: 'system', subtype: 'init', apiKeySource: 'login', cwd: '/w', session_id: SESSION, model: 'Claude 4.5 Sonnet', permissionMode: 'default' },
    { type: 'user', message: { role: 'user', content: [{ type: 'text', text: 'go' }] }, session_id: SESSION },
    tool('mc-1', 'started'), tool('mc-1', 'completed'),
    usage('mc-1', T1, { inputTokens: 40, outputTokens: 8, cacheReadTokens: 900, cacheWriteTokens: 30 }),
    usage('mc-2', T2, { inputTokens: 30, outputTokens: 12, cacheReadTokens: 1000, cacheWriteTokens: 0, reasoningTokens: 4 }),
    { type: 'assistant', message: { role: 'assistant', content: [{ type: 'text', text: 'done' }] }, session_id: SESSION },
    result,
  );

  it('reads each model call as its own event: its id the model call id, its time, its tokens and its tool calls', () => {
    const got = cursorUsage(stream, { ...AT, model: 'sonnet-4.5' });
    expect(got?.session).toBe(SESSION);
    expect(got?.use.calls).toEqual([
      { id: 'mc-1', turn: 'req-1', at: '2026-12-02T10:00:03.000Z', model: 'sonnet-4.5', input: 40, output: 8, cacheRead: 900, cacheWrite: 30, toolCalls: 1, toolHash: toolHashOf(['readToolCall\n{"path":"a.txt"}']), status: 'ok' },
      { id: 'mc-2', turn: 'req-1', at: '2026-12-02T10:00:07.500Z', model: 'sonnet-4.5', input: 30, output: 12, cacheRead: 1000, cacheWrite: 0, reasoning: 4, status: 'ok' },
    ]);
  });

  it('sums the calls to the turn\'s use, each call a turn of its model, as the result\'s usage sums them', () => {
    expect(cursorUsage(stream, { ...AT, model: 'sonnet-4.5' })?.use.models).toEqual([{ model: 'sonnet-4.5', turns: 2, input: 70, output: 20, cacheRead: 1900, cacheWrite: 30 }]);
  });

  it('keeps the calls of a turn that printed no result, its session from the calls\' lines', () => {
    const cut = stream.split('\n').filter((l) => !l.includes('"type":"result"')).join('\n');
    const got = cursorUsage(cut, AT);
    expect(got?.session).toBe(SESSION);
    expect(got?.use.calls?.map((c) => [c.id, c.turn, c.model])).toEqual([['mc-1', `${SESSION}@${AT.first}`, 'claude-4.5-sonnet'], ['mc-2', `${SESSION}@${AT.first}`, 'claude-4.5-sonnet']]);
  });

  // Issue #3019 part 10: the init line names the model that served the turn by its display name only.
  it('keeps the model asked for when the init line\'s display name names each of its parts', () => {
    const thinking = stream.replace('"Claude 4.5 Sonnet"', '"Claude 4.5 Sonnet (Thinking)"');
    expect(cursorUsage(thinking, { ...AT, model: 'sonnet-4.5-thinking' })?.use.calls?.map((c) => c.model)).toEqual(['sonnet-4.5-thinking', 'sonnet-4.5-thinking']);
    expect(cursorUsage(stream.replace('"Claude 4.5 Sonnet"', '"GPT-5"'), { ...AT, model: 'gpt-5' })?.use.calls?.[0]?.model).toBe('gpt-5');
  });

  it('keeps the display name as a slug when it is not the model asked for, or when none was asked for', () => {
    expect(cursorUsage(stream, { ...AT, model: 'gpt-5' })?.use.calls?.map((c) => c.model)).toEqual(['claude-4.5-sonnet', 'claude-4.5-sonnet']);
    expect(cursorUsage(stream, { ...AT, model: 'sonnet-4.5-thinking' })?.use.calls?.[0]?.model).toBe('claude-4.5-sonnet');
    expect(cursorUsage(stream, AT)?.use.calls?.[0]?.model).toBe('claude-4.5-sonnet');
  });

  it('names the model asked for, else cursor-agent\'s default, when no init line names one', () => {
    const noInit = stream.split('\n').filter((l) => !l.includes('"subtype":"init"')).join('\n');
    expect(cursorUsage(noInit, AT)?.use.calls?.[0]?.model).toBe('cursor-agent:default');
    expect(cursorUsage(noInit, { ...AT, model: 'gpt-5' })?.use.calls?.[0]?.model).toBe('gpt-5');
    const odd = stream.replace('"Claude 4.5 Sonnet"', '"  !!  "');
    expect(cursorUsage(odd, AT)?.use.calls?.[0]?.model).toBe('cursor-agent:default');
  });

  it('reads the result\'s usage as one call when the CLI printed no model call (before 2026.11.05)', () => {
    const got = cursorUsage(lines(result), { ...AT, model: 'sonnet-4.5' });
    expect(got?.use.calls).toEqual([{
      id: 'req-1', turn: 'req-1', at: AT.first, model: 'sonnet-4.5', input: 70, output: 20, cacheRead: 1900, cacheWrite: 30, reasoning: 4, durationMs: 9000, status: 'ok',
    }]);
  });

  it('passes over a model call line with no id, and reads nothing from a stream with no tokens', () => {
    const noId = lines({ ...usage('mc-1', T1, { inputTokens: 5, outputTokens: 1, cacheReadTokens: 0, cacheWriteTokens: 0 }), model_call_id: '' }, { ...result, usage: undefined });
    expect(cursorUsage(noId, AT)).toBeUndefined();
    expect(cursorUsage(lines({ ...result, usage: undefined }), AT)).toBeUndefined();
  });
});

// Issue #3023 part 34: the tool hash of each call (the runaway rule's repeated tool call) from each print-mode CLI's own
// events: each tool use its name and its input as JSON, as the session log gives them (`toolHashOf`). Only the hash is kept.
describe('the tool hash of a print-mode call', () => {
  const use = (name: string, input: unknown): string => `${name}\n${JSON.stringify(input)}`;

  it('codex: the tool items of the turn, each its type and its input', () => {
    const out = lines(
      { type: 'thread.started', thread_id: 't1' },
      { type: 'item.completed', item: { id: 'item_1', type: 'command_execution', command: 'npm test', aggregated_output: 'many lines', exit_code: 1, status: 'failed' } },
      { type: 'item.completed', item: { id: 'item_2', type: 'mcp_tool_call', server: 's', tool: 'read', arguments: { path: 'a' }, result: { content: [] }, status: 'completed' } },
      { type: 'item.completed', item: { id: 'item_3', type: 'agent_message', text: 'done' } },
      { type: 'turn.completed', usage: { input_tokens: 10, output_tokens: 1 } },
      { type: 'turn.completed', usage: { input_tokens: 10, output_tokens: 1 } },
    );
    const [one, two] = codexUsage(out, AT)!.use.calls!;
    expect(one!.toolHash).toBe(toolHashOf([use('command_execution', { command: 'npm test' }), use('mcp_tool_call', { server: 's', tool: 'read', arguments: { path: 'a' } })]));
    expect(two!.toolHash).toBeUndefined();
    // Its output and its exit code are not in it: the same command with another output has the same hash.
    expect(codexUsage(out.replace('many lines', 'other').replace('"exit_code":1', '"exit_code":0'), AT)!.use.calls![0]!.toolHash).toBe(one!.toolHash);
  });

  it('opencode: the tool uses of the step\'s message, each its tool and its input', () => {
    const s = 'ses_1';
    const tool = (id: string, input: unknown) => ({ type: 'tool_use', sessionID: s, part: { sessionID: s, messageID: 'msg_1', type: 'tool', id, tool: 'bash', state: { status: 'completed', input, output: 'x' } } });
    const out = lines(tool('call_1', { command: 'ls' }), tool('call_1', { command: 'ls' }), tool('call_2', { command: 'pwd' }),
      { type: 'step_finish', sessionID: s, part: { id: 'prt_1', sessionID: s, messageID: 'msg_1', type: 'step-finish', tokens: { input: 1, output: 1, cache: {} } } });
    expect(opencodeUsage(out, AT)!.use.calls![0]).toMatchObject({ toolCalls: 3, toolHash: toolHashOf([use('bash', { command: 'ls' }), use('bash', { command: 'pwd' })]) });
  });

  it('omp: the tool calls in the message\'s content, each its name and its arguments', () => {
    const out = lines({ type: 'session', id: 's' }, { type: 'agent_end', messages: [
      { role: 'assistant', content: [{ type: 'toolCall', id: 'c1', name: 'bash', arguments: { command: 'printf x' } }], usage: { input: 1, output: 1 } },
      { role: 'assistant', content: [{ type: 'text', text: 'done' }], usage: { input: 1, output: 1 } },
    ] });
    const calls = ompUsage(out, AT)!.use.calls!;
    expect(calls.map((c) => c.toolHash)).toEqual([toolHashOf([use('bash', { command: 'printf x' })]), undefined]);
  });

  it('cursor-agent: the completed tool calls that name the model call, each its kind and its args', () => {
    const done = (call: string, id: string, path: string) => ({ type: 'tool_call', subtype: 'completed', call_id: id, model_call_id: call, tool_call: { readToolCall: { args: { path }, result: { success: { content: 'text' } } } } });
    const out = lines(
      { type: 'tool_call', subtype: 'started', call_id: 't0', model_call_id: 'mc-1', tool_call: { readToolCall: { args: { path: 'a' } } } },
      done('mc-1', 't0', 'a'),
      { type: 'usage', subtype: 'model_call', model_call_id: 'mc-1', usage: { inputTokens: 1, outputTokens: 1 }, session_id: 's' },
      { type: 'usage', subtype: 'model_call', model_call_id: 'mc-2', usage: { inputTokens: 1, outputTokens: 1 }, session_id: 's' },
      { type: 'result', session_id: 's' },
    );
    expect(cursorUsage(out, AT)!.use.calls!.map((c) => c.toolHash)).toEqual([toolHashOf([use('readToolCall', { path: 'a' })]), undefined]);
  });
});

// Issue #3023 part 34: the prompt hash of a print-mode turn (the rogue prompt rule's repeated prompt): the text the hopper
// sent, on the first call of the turn only, as the session log gives it to the first call after a prompt.
describe('the prompt hash of a print-mode turn', () => {
  const call = (id: string) => ({ id, model: 'm', input: 1, output: 1, cacheRead: 0, cacheWrite: 0 });
  const turn = { models: [{ model: 'm', turns: 2, input: 2, output: 2, cacheRead: 0, cacheWrite: 0 }], first: AT.first, last: AT.last, calls: [call('a'), call('b')] };

  it('goes on the turn\'s first call, never on the others, and holds no text', () => {
    const got = withPromptHash(turn, 'Write a greeting');
    expect(got.calls!.map((c) => c.promptHash)).toEqual([promptHashOf('Write a greeting'), undefined]);
    expect(JSON.stringify(got)).not.toContain('greeting');
    expect(withPromptHash(turn, 'Write a greeting').calls![0]!.promptHash).toBe(withPromptHash(turn, '  Write a greeting\n').calls![0]!.promptHash);
    expect(turn.calls[0]).not.toHaveProperty('promptHash');
  });

  it('changes nothing for a turn with no calls or no text', () => {
    expect(withPromptHash({ models: [] }, 'x')).toEqual({ models: [] });
    expect(withPromptHash(turn, '  ').calls!.map((c) => c.promptHash)).toEqual([undefined, undefined]);
  });
});
