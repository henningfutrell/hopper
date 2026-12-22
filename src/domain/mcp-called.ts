// Which tools of its MCP servers a job's agent called (issue #3456 part 5, design.md "Shared tools attached to jobs"). Pure.
// Each agent CLI says a call in its own output (src/executors/print-mcp-tools.ts) or in its session log
// (token-usage.ts, `mcpTools`). Only a tool of a server the hopper gave the job counts, by the server's name and the tool's:
// never an input, an answer, or a tool of the agent's own servers.
import { MCP_TOOL_NAME } from './mcp-registry.ts';

/** A tool of a server of the MCP registry, as the server names it. */
export interface McpToolCalled { server: string; tool: string }

/** The tools of `calls` that belong to the servers `given`, each once, by server then tool. */
export function mcpToolsOf(calls: readonly McpToolCalled[], given: readonly string[]): McpToolCalled[] {
  const kept = new Map(calls.filter((c) => given.includes(c.server) && MCP_TOOL_NAME.test(c.tool)).map(({ server, tool }) => [`${server} ${tool}`, { server, tool }]));
  return [...kept.values()].sort((a, b) => a.server.localeCompare(b.server) || a.tool.localeCompare(b.tool));
}

/** The start of each MCP tool's name in Claude Code: `mcp__<server>__<tool>`. */
export const CLAUDE_MCP_PREFIX = 'mcp__';

/** The tools Claude Code names `names`. A server's name may hold `__` too, so the longest given server that fits is the one. */
export function claudeMcpTools(names: readonly string[], given: readonly string[]): McpToolCalled[] {
  const longest = [...given].sort((a, b) => b.length - a.length);
  return mcpToolsOf(names.flatMap((name) => {
    const server = longest.find((s) => name.startsWith(`${CLAUDE_MCP_PREFIX}${s}__`));
    return server === undefined ? [] : [{ server, tool: name.slice(CLAUDE_MCP_PREFIX.length + server.length + 2) }];
  }), given);
}
