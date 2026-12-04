// The MCP registry (issue #3176 part 7, design.md "MCP registry verification"). Pure. The MCP servers the user's admin
// allows, each defined once by the hopper, and which of them each org, repository or machine may use. With the
// `mcpRegistry` security control on for a job, its agent starts with the allowed servers' definitions as its only MCP
// config: a server the repository's `.mcp.json`, the machine's own config or the instance's arguments name is not
// loaded. With the control off (the default), nothing here is read and the agent starts as it did before.

/** One MCP server as the hopper defines it: a local command, or a remote URL. No variables and no headers: no secret. */
export type McpServer =
  | { type: 'stdio'; command: string; args: string[] }
  | { type: 'http' | 'sse'; url: string };

/** The registry: the servers by name, and the names each scope allows. A scope that names no list leaves it to a wider one. */
export interface McpRegistrySettings {
  servers: Record<string, McpServer>;
  /** All the user's work. Absent: no server, unless a narrower scope names a list. */
  all?: string[] | undefined;
  /** The repositories of one org: the owner part of `owner/name`, in lowercase. */
  orgs: Record<string, string[]>;
  /** One repository, by `owner/name` in lowercase. */
  repos: Record<string, string[]>;
  /** One machine, by its machine id. */
  machines: Record<string, string[]>;
}

/** The registry of a user who never set one: no server, so with the control on a job gets no MCP server at all. */
export const NO_MCP_REGISTRY: McpRegistrySettings = { servers: {}, orgs: {}, repos: {}, machines: {} };

/** A server's name: what Claude puts in its tools' names (`mcp__<name>__<tool>`). */
export const MCP_SERVER_NAME = /^[A-Za-z0-9_-]{1,64}$/;

/** The job's MCP config file, beside its proxy token, and the variable that names it on the machine. */
export const MCP_CONFIG_FILE = 'hopper/mcp.json';
export const MCP_CONFIG_VARIABLE = 'HOPPER_MCP_CONFIG';

/** Where the registry is read: the work's repository (`owner/name`) and the machine it runs on. */
export interface McpRegistryAt { repo?: string | undefined; machine?: string | undefined }

/** Where the allowed list came from: the scope that named it, or `unset` (no scope named one: no server). */
export type McpAllowedFrom = 'unset' | 'all' | 'org' | 'repo' | 'machine';

const sortedUnique = (names: readonly string[]): string[] => [...new Set(names)].sort();

function normalScopes(scopes: Record<string, string[]>, lower: boolean): Record<string, string[]> {
  const out: Record<string, string[]> = {};
  for (const [name, list] of Object.entries(scopes)) out[lower ? name.toLowerCase() : name] = sortedUnique(list);
  return out;
}

/** The registry as it is kept: orgs and repositories in lowercase, each list sorted with no name twice. */
export function normalMcpRegistry(s: McpRegistrySettings): McpRegistrySettings {
  return {
    servers: s.servers, ...(s.all ? { all: sortedUnique(s.all) } : {}),
    orgs: normalScopes(s.orgs, true), repos: normalScopes(s.repos, true), machines: normalScopes(s.machines, false),
  };
}

/** The names a list uses that the registry does not define: a save with any is refused. */
export function unknownMcpServers(s: McpRegistrySettings): string[] {
  const lists = [s.all ?? [], ...Object.values(s.orgs), ...Object.values(s.repos), ...Object.values(s.machines)];
  return sortedUnique(lists.flat().filter((n) => !Object.hasOwn(s.servers, n)));
}

/**
 * The servers work of `at.repo` on `at.machine` may use: the list of the most specific scope that names one — the machine,
 * then the repository, then its org, then all the user's work —, else none.
 */
export function allowedMcpServers(s: McpRegistrySettings, at: McpRegistryAt): { servers: string[]; from: McpAllowedFrom } {
  const repo = at.repo?.toLowerCase();
  const org = repo?.split('/')[0];
  const layers: [McpAllowedFrom, string[] | undefined][] = [
    ['machine', at.machine === undefined ? undefined : s.machines[at.machine]],
    ['repo', repo === undefined ? undefined : s.repos[repo]],
    ['org', org === undefined ? undefined : s.orgs[org]],
    ['all', s.all],
  ];
  const hit = layers.find(([, list]) => list !== undefined);
  return hit ? { servers: hit[1]!.filter((n) => Object.hasOwn(s.servers, n)), from: hit[0] } : { servers: [], from: 'unset' };
}

/** The agent's MCP config of the allowed servers, in Claude Code's `--mcp-config` form. */
export function mcpConfigOf(s: McpRegistrySettings, names: readonly string[]): { mcpServers: Record<string, McpServer> } {
  return { mcpServers: Object.fromEntries(names.map((n) => [n, s.servers[n]!])) };
}

/** What a change records (`mcp_registry.changed`): how many servers and how many scopes of each kind name a list. */
export function mcpRegistryCounts(s: McpRegistrySettings): { servers: number; all: boolean; orgs: number; repos: number; machines: number } {
  return { servers: Object.keys(s.servers).length, all: s.all !== undefined, orgs: Object.keys(s.orgs).length, repos: Object.keys(s.repos).length, machines: Object.keys(s.machines).length };
}

/**
 * A job's MCP config file and the variable that names it, while the `mcpRegistry` control is on for its work (`on`): the
 * allowed servers' definitions, none when no scope allows one. Nothing while it is off: the agent starts as before.
 */
export function jobMcpConfig(on: boolean, s: McpRegistrySettings, at: McpRegistryAt): { files: Record<string, string>; paths: Record<string, string> } {
  if (!on) return { files: {}, paths: {} };
  return { files: { [MCP_CONFIG_FILE]: JSON.stringify(mcpConfigOf(s, allowedMcpServers(s, at).servers)) }, paths: { [MCP_CONFIG_VARIABLE]: MCP_CONFIG_FILE } };
}
