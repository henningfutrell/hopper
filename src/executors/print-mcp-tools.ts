// The MCP tools a print-mode turn called (issue #3456 part 5, design.md "Shared tools attached to jobs"), read from what the
// CLI prints: names only, never an input or an answer. The shapes are the real CLIs' (claude 2.1.355 stream-json, codex-cli
// 0.179 `mcp_tool_call` items, opencode 2.4's `execute` tool, which calls MCP tools from its code, and omp 19.8's `bash`
// tool, which runs them as commands). cursor-agent is given no server.
import { claudeMcpTools, mcpToolsOf, type McpToolCalled } from '../domain/mcp-called.ts';
import { MCP_ATTACH_PLUGIN } from '../domain/mcp-registry.ts';
import { CODEX_SERVER_PREFIX } from './mcp-attach.ts';
import type { PrintAgent } from './print-agents.ts';

type Json = Record<string, unknown>;
const obj = (v: unknown): Json => (v && typeof v === 'object' ? v as Json : {});
const list = (v: unknown): Json[] => (Array.isArray(v) ? v.map(obj) : []);

function events(stdout: string): Json[] {
  return stdout.split('\n').flatMap((line) => {
    if (!line.startsWith('{')) return [];
    try { return [obj(JSON.parse(line))]; } catch { return []; }
  });
}

/** A call, when both names are texts and the server's has the prefix the CLI's config gave it. */
const call = (server: unknown, tool: unknown, prefix = ''): McpToolCalled[] =>
  (typeof server === 'string' && typeof tool === 'string' && server.startsWith(prefix) ? [{ server: server.slice(prefix.length), tool }] : []);

const READERS: Partial<Record<PrintAgent, (stdout: string) => McpToolCalled[]>> = {
  codex: (stdout) => events(stdout).map((e) => obj(e.item)).filter((i) => i.type === 'mcp_tool_call').flatMap((i) => call(i.server, i.tool, CODEX_SERVER_PREFIX)),
  // `<server>.<tool>`: a server's name holds no dot.
  opencode: (stdout) => events(stdout).map((e) => obj(e.part)).filter((p) => p.type === 'tool')
    .flatMap((p) => list(obj(obj(obj(p.state).metadata).metadata).toolCalls)).flatMap((t) => {
      const name = String(t.tool), dot = name.indexOf('.');
      return dot > 0 ? call(name.slice(0, dot), name.slice(dot + 1)) : [];
    }),
  // A command's help names no server: only a call has `inner`.
  omp: (stdout) => events(stdout).filter((e) => e.type === 'agent_end').flatMap((e) => list(e.messages)).filter((m) => m.role === 'toolResult')
    .flatMap((m) => list(obj(m.details).toolCommands)).map((t) => obj(t.inner)).flatMap((i) => call(i.serverName, i.mcpToolName, `${MCP_ATTACH_PLUGIN}:`)),
};

/** A tool's name as `CLAUDE_EVENTS` prints it, one a line. */
const CLAUDE_NAME = /^"name":"([^"]+)"$/;

/** The tools of the servers `given` that the turn which printed `stdout` called. */
export function printMcpTools(agent: PrintAgent, stdout: string, given: readonly string[]): McpToolCalled[] {
  if (given.length === 0) return [];
  if (agent === 'claude') return claudeMcpTools(stdout.split('\n').flatMap((l) => CLAUDE_NAME.exec(l)?.[1] ?? []), given);
  return mcpToolsOf(READERS[agent]?.(stdout) ?? [], given);
}

/**
 * What starts Claude in print mode when it has servers of the hopper's: `-p --output-format json` names no tool, so Claude
 * prints its events (`stream-json`) into a file of the job's temp dir, and the turn prints only the names of the MCP tools
 * called, then the result — the same object `json` prints, or the last line when Claude gave none. So the hopper reads no
 * more of a turn than before, however long it was. The exit code is Claude's.
 */
export const CLAUDE_EVENTS = ['sh', '-c', [
  'f="$TMPDIR/hopper-turn-events"; "$@" >"$f"; code=$?',
  'grep -o \'"name":"mcp__[A-Za-z0-9_./-]*"\' "$f" | sort -u',
  'said=$(grep \'"type":"result"\' "$f" | tail -n 1); printf \'%s\\n\' "${said:-$(tail -n 1 "$f")}"',
  'rm -f "$f"; exit "$code"',
].join('\n'), 'hopper-turn'];

/** Claude's own answer in what `CLAUDE_EVENTS` printed: its last line. */
export const claudeAnswerOf = (stdout: string): string => stdout.trimEnd().split('\n').at(-1) ?? '';
