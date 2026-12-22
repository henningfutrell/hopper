// The checks of the MCP registry's servers from the command line (issue #3456 part 3, design.md "Shared tools attached to
// jobs"): `hopper mcp` prints each server's last check, `hopper mcp check` makes one now. Exit 1 while a server fails, so a
// script can check it. `hopper mcp refresh`: the shared indexes' refreshes (cli-operator-mcp-refresh.ts).
import { parseArgs } from 'node:util';
import { usage, type Call } from './cli-operator-call.ts';
import { MCP_REFRESH_USAGE, mcpRefreshCall } from './cli-operator-mcp-refresh.ts';
import type { McpHealthView } from './domain/mcp-health.ts';

export const MCP_USAGE = `  hopper mcp                                         the shared MCP servers' last checks: state, tools, why, for each server and
                                                     machine. Exit 1 while one fails
  hopper mcp check [<server>]                        check one server, or every one, now. Exit 1 while one fails
${MCP_REFRESH_USAGE}`;

const fails = (h: McpHealthView): number => (h.checks.some((c) => c.state === 'failing') ? 1 : 0);

export function mcpCall(args: string[]): Call {
  if (args[0] === 'refresh') return mcpRefreshCall(args.slice(1));
  const { positionals } = parseArgs({ args, allowPositionals: true, options: {} });
  const healthOf = (r: unknown): McpHealthView => (r as { health: McpHealthView }).health;
  if (positionals.length === 0) return { role: 'viewer', path: '/api/mcp-registry', pick: healthOf, exit: (r) => fails(healthOf(r)) };
  if (positionals[0] === 'check' && positionals.length <= 2) {
    return { role: 'admin', path: '/ui/api/mcp-registry/check', body: async () => (positionals[1] ? { server: positionals[1] } : {}), exit: (r) => fails(r as McpHealthView) };
  }
  throw usage('mcp | hopper mcp check [<server>] | hopper mcp refresh');
}
