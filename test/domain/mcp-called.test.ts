// Issue #3456 part 5: which tools of its registry servers a job's agent called: the names an agent CLI gives them, read back
// to the server and the tool. A tool of a server the job was not given by the hopper is not the hopper's to record.
import { describe, expect, it } from 'vitest';
import { claudeMcpTools, mcpToolsOf } from '../../src/domain/mcp-called.ts';
import { sessionTokenUse } from '../../src/domain/token-usage.ts';

describe('the tools an agent called', () => {
  it('keeps the tools of the servers given only, each once, sorted', () => {
    const calls = [{ server: 'graph', tool: 'search' }, { server: 'own', tool: 'read' }, { server: 'graph', tool: 'explore' }, { server: 'graph', tool: 'search' }];
    expect(mcpToolsOf(calls, ['graph'])).toEqual([{ server: 'graph', tool: 'explore' }, { server: 'graph', tool: 'search' }]);
  });

  it('drops a name that is no plain MCP tool name', () => {
    expect(mcpToolsOf([{ server: 'graph', tool: 'a b\nc' }, { server: 'graph', tool: '' }], ['graph'])).toEqual([]);
  });

  it('reads Claude\'s names, also of a server whose name holds two underscores', () => {
    expect(claudeMcpTools(['mcp__code-graph__explore', 'mcp__own__x', 'Bash', 'mcp__a__b__c'], ['code-graph', 'a', 'a__b'])).toEqual([{ server: 'a__b', tool: 'c' }, { server: 'code-graph', tool: 'explore' }]);
  });

  it('a session log gives the names of the MCP tools called, never an input', () => {
    const line = (id: string, content: object[]) => JSON.stringify({ type: 'assistant', requestId: id, message: { id, model: 'claude-opus-5-5', role: 'assistant', content, usage: { input_tokens: 1, output_tokens: 1 } } });
    const use = sessionTokenUse([
      line('m1', [{ type: 'tool_use', id: 't1', name: 'mcp__graph__explore', input: { q: 'private words' } }, { type: 'tool_use', id: 't2', name: 'Read', input: {} }]),
      line('m2', [{ type: 'tool_use', id: 't3', name: 'mcp__graph__explore', input: {} }]),
    ].join('\n'));
    expect(use.mcpTools).toEqual(['mcp__graph__explore']);
    expect(JSON.stringify(use)).not.toContain('private words');
    expect(sessionTokenUse(line('m1', [{ type: 'text', text: 'hi' }])).mcpTools).toBeUndefined();
  });
});
