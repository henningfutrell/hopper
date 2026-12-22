// Issue #3456 part 5: the MCP tools a print-mode turn says it called, from the real CLIs' output (claude 2.1.355, codex-cli
// 0.179, opencode 2.4, omp 19.8), cut to the fields read.
import { describe, expect, it } from 'vitest';
import { printMcpTools } from '../../src/executors/print-mcp-tools.ts';

const lines = (...o: object[]): string => o.map((x) => JSON.stringify(x)).join('\n');
const EXPLORE = [{ server: 'code-graph', tool: 'spanner_explore' }];

describe('the MCP tools a print-mode turn called', () => {
  it('claude: the names its turn wrapper prints before the result', () => {
    expect(printMcpTools('claude', `"name":"mcp__code-graph__spanner_explore"\n${lines({ type: 'result', result: 'mcp__code-graph__other' })}`, ['code-graph'])).toEqual(EXPLORE);
  });

  it('codex: mcp_tool_call items, the hopper\'s prefix taken off the server', () => {
    const out = lines(
      { type: 'item.completed', item: { id: 'i1', type: 'mcp_tool_call', server: 'hopper-code-graph', tool: 'spanner_explore', arguments: { q: 'a' }, status: 'completed' } },
      { type: 'item.completed', item: { id: 'i2', type: 'mcp_tool_call', server: 'code-graph', tool: 'of_the_machine', status: 'completed' } },
      { type: 'item.completed', item: { id: 'i3', type: 'command_execution', command: 'ls' } });
    expect(printMcpTools('codex', out, ['code-graph'])).toEqual(EXPLORE);
  });

  it('opencode: the tool calls its execute tool made', () => {
    const out = lines({ type: 'tool_use', part: { type: 'tool', tool: 'execute', state: { status: 'completed', input: { code: 'x' }, metadata: { metadata: { toolCalls: [{ tool: 'code-graph.spanner_explore', status: 'completed', input: { q: 'a' } }, { tool: 'own.read', status: 'completed' }] } } } } });
    expect(printMcpTools('opencode', out, ['code-graph'])).toEqual(EXPLORE);
  });

  it('omp: the MCP commands its bash tool ran, not their help', () => {
    const result = (toolCommands: object[]) => ({ role: 'toolResult', toolName: 'bash', content: [], details: { toolCommands } });
    const out = lines({ type: 'agent_end', messages: [
      result([{ tool: 'mcp__hopper_tools_code_graph_spanner_explore', mode: 'execute', inner: { serverName: 'hopper-tools:code-graph', mcpToolName: 'spanner_explore' } }]),
      result([{ tool: 'mcp__hopper_tools_code_graph_other', mode: 'help' }]),
      { role: 'toolResult', toolName: 'mcp__x', content: [], details: { serverName: 'code-graph', mcpToolName: 'of_the_machine' } },
    ] });
    expect(printMcpTools('omp', out, ['code-graph'])).toEqual(EXPLORE);
  });

  it('none: cursor-agent, no server given, and a turn that called none', () => {
    expect(printMcpTools('cursor-agent', lines({ type: 'result' }), ['code-graph'])).toEqual([]);
    expect(printMcpTools('codex', lines({ type: 'item.completed', item: { type: 'mcp_tool_call', server: 'hopper-fs', tool: 'x' } }), [])).toEqual([]);
  });
});
