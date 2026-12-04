// The MCP registry at the agent (issue #3176 part 7, design.md "MCP registry verification"): with the `mcpRegistry`
// security control on for a job, the hopper places the allowed servers' config with the job (HOPPER_MCP_CONFIG, a file
// beside its proxy token), and its agent starts with that config as its only MCP config. Claude Code takes it with
// `--strict-mcp-config`, which drops every server of the repository's `.mcp.json`, the machine's user config and any
// plugin; an `--mcp-config` the instance's own arguments name is dropped too. An agent the hopper cannot hold to one MCP
// config does not start while the control is on: fail closed. With the control off, no variable, and nothing changes.
import { MCP_CONFIG_VARIABLE } from '../domain/mcp-registry.ts';

/** The job's MCP config file, from its variables; undefined: the control is off for the job. */
export const mcpConfigPathOf = (env: Readonly<Record<string, string | undefined>>): string | undefined => env[MCP_CONFIG_VARIABLE] || undefined;

const MCP_CONFIG = '--mcp-config';
const STRICT = '--strict-mcp-config';

/**
 * Claude's arguments held to the config at `path`: the `--mcp-config` the arguments name (its values up to the next
 * option; the flag takes a list) and `--strict-mcp-config` dropped, then the job's config, strict.
 */
export function withMcpRegistry(args: readonly string[], path: string): string[] {
  const rest: string[] = [];
  for (let i = 0; i < args.length; i++) {
    const a = args[i]!;
    if (a === STRICT || a.startsWith(`${MCP_CONFIG}=`)) continue;
    if (a === MCP_CONFIG) { while (i + 1 < args.length && !args[i + 1]!.startsWith('-')) i++; continue; }
    rest.push(a);
  }
  return [...rest, STRICT, MCP_CONFIG, path];
}

/** Why a print-mode agent does not start while the control is on: the hopper cannot hold it to one MCP config. */
export const mcpRegistryRefusal = (agent: string): string =>
  `the MCP registry is on for this job, and the hopper cannot hold ${agent} to the registry's MCP servers: it does not start (issue #3176 part 7)`;
