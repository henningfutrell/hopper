// The turn signals of a print-mode turn (issue #3020 part 4): tool errors, compaction, passing tests and image input, read
// from each CLI's own JSON; a CLI that says none gives none.
import { describe, expect, it } from 'vitest';
import { turnSignals } from '../../src/executors/print-signals.ts';

const lines = (...o: unknown[]) => o.map((x) => JSON.stringify(x)).join('\n');

describe('turn signals', () => {
  it('reads codex command runs: failed ones as tool errors, a passing test run', () => {
    const cmd = (command: string, exit_code: number) => ({ type: 'item.completed', item: { type: 'command_execution', command, exit_code } });
    expect(turnSignals('codex', lines(cmd('ls', 0), cmd('cat x', 1), cmd('npm test', 0)))).toEqual({ toolErrors: 1, compacted: false, testsPassed: true, image: false });
    expect(turnSignals('codex', lines(cmd('npm test', 1), cmd('npm test', 0)))).toMatchObject({ toolErrors: 1, testsPassed: false });
  });

  it('reads opencode tool errors and a compaction', () => {
    const tool = (status: string) => ({ type: 'tool_use', part: { type: 'tool', state: { status, input: { command: 'ls' } } } });
    expect(turnSignals('opencode', lines(tool('error'), tool('completed'), { type: 'text', part: { type: 'compaction' } }))).toMatchObject({ toolErrors: 1, compacted: true });
  });

  it('reads omp tool results and image input', () => {
    const end = { type: 'agent_end', messages: [
      { role: 'user', content: [{ type: 'image', data: 'x' }] },
      { role: 'assistant', content: [{ type: 'toolCall', id: 'c1', arguments: { command: 'pytest' } }] },
      { role: 'toolResult', toolCallId: 'c1', isError: true, content: [] },
    ] };
    expect(turnSignals('omp', lines(end))).toEqual({ toolErrors: 1, compacted: false, testsPassed: false, image: true });
  });

  it('reads claude\'s refused tool calls, and nothing from a CLI it cannot read', () => {
    expect(turnSignals('claude', JSON.stringify({ type: 'result', permission_denials: [{ tool_name: 'Bash' }] }))).toMatchObject({ toolErrors: 1 });
    expect(turnSignals('claude', 'not json')).toMatchObject({ toolErrors: 0 });
    expect(turnSignals('cursor-agent', '{}')).toEqual({ toolErrors: 0, compacted: false, testsPassed: false, image: false });
  });

  // cursor-agent 2026.11 stream-json (issue #3019 part 9): each completed `tool_call` line carries its ToolCall as proto JSON.
  it('reads cursor-agent\'s completed tool calls: a failed or refused one as a tool error, a passing test run', () => {
    const done = (tool: unknown) => ({ type: 'tool_call', subtype: 'completed', call_id: 'c', model_call_id: 'm', session_id: 's', tool_call: tool });
    const shell = (command: string, result: unknown) => done({ shellToolCall: { args: { command }, result } });
    const started = { type: 'tool_call', subtype: 'started', call_id: 'c', tool_call: { shellToolCall: { args: { command: 'npm test' } } } };
    expect(turnSignals('cursor-agent', lines(
      started,
      shell('npm test', { success: { exitCode: 0 } }),
      shell('cat x', { failure: { exitCode: 1 } }),
      shell('rm -rf /', { rejected: { reason: 'no' } }),
      done({ readToolCall: { args: { path: 'a' }, result: { error: { errorMessage: 'gone' } } } }),
      done({ editToolCall: { args: { path: 'a' }, result: { success: {} } } }),
      { type: 'result', subtype: 'success', result: 'done' },
    ))).toEqual({ toolErrors: 3, compacted: false, testsPassed: true, image: false });
    expect(turnSignals('cursor-agent', lines(shell('npm test', { failure: { exitCode: 1 } }), shell('npm test', { success: { exitCode: 0 } }))))
      .toMatchObject({ toolErrors: 1, testsPassed: false });
    expect(turnSignals('cursor-agent', lines(shell('vitest run', { timeout: { timeoutMs: 5 } })))).toMatchObject({ toolErrors: 1, testsPassed: false });
  });
});
