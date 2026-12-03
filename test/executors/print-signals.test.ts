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
});
