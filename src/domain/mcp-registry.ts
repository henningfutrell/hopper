// The MCP registry (issue #3176 part 7, design.md "MCP registry verification"). Pure. The MCP servers the user's admin
// allows, each defined once by the hopper, and which of them each org, repository or machine may use. With the
// `mcpRegistry` security control on for a job, its agent starts with the allowed servers' definitions as its only MCP
// config: a server the repository's `.mcp.json`, the machine's own config or the instance's arguments name is not
// loaded. With the control off (the default), nothing here is read and the agent starts as it did before.

/**
 * One MCP server as the hopper defines it: a local command, or a remote URL. No variables and no headers: no secret. The
 * `pins` of a local command (part 8, design.md "MCP tool pinning") or a Streamable HTTP server (part 13): each tool's name
 * → the SHA-256 of its definition, read only while the `toolPinning` control is on. A legacy SSE server takes none.
 */
export type McpServer =
  | { type: 'stdio'; command: string; args: string[]; pins?: Record<string, string> | undefined }
  | { type: 'http'; url: string; pins?: Record<string, string> | undefined }
  | { type: 'sse'; url: string };

/** A tool's pin: the SHA-256 of its definition (its keys sorted, as JSON), in lowercase hex. */
export const MCP_TOOL_PIN = /^[0-9a-f]{64}$/;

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

/** A server's definition as the agent's config gives it: its pins are the hopper's, never the agent's. */
const configOf = (server: McpServer): McpServer =>
  server.type === 'stdio' ? { type: 'stdio', command: server.command, args: server.args } : { type: server.type, url: server.url };

/** The agent's MCP config of the allowed servers, in Claude Code's `--mcp-config` form. */
export function mcpConfigOf(s: McpRegistrySettings, names: readonly string[]): { mcpServers: Record<string, McpServer> } {
  return { mcpServers: Object.fromEntries(names.map((n) => [n, configOf(s.servers[n]!)])) };
}

/** The `sh -c` line that runs the pin gateway from beside the job's MCP config: `$0` is a name, then the gateway's arguments. */
const PIN_GATEWAY = 'exec node "$(dirname "$HOPPER_MCP_CONFIG")/mcp-pin.mjs" "$@"';

/**
 * The agent's MCP config while `toolPinning` is on (part 8): each local server behind the pin gateway, with its pins (none:
 * every tool is refused), and each Streamable HTTP server behind it too (part 13), reached by the gateway at its URL. A
 * legacy SSE server is left out: the gateway does not speak that transport, so it cannot pin one.
 */
export function pinnedMcpConfigOf(s: McpRegistrySettings, names: readonly string[]): { mcpServers: Record<string, McpServer> } {
  const out: Record<string, McpServer> = {};
  for (const n of names) {
    const server = s.servers[n]!;
    if (server.type === 'sse') continue;
    const gateway = ['-c', PIN_GATEWAY, 'hopper-mcp-pin', n, JSON.stringify(server.pins ?? {})];
    if (server.type === 'stdio') out[n] = { type: 'stdio', command: 'sh', args: [...gateway, server.command, ...server.args] };
    else out[n] = { type: 'stdio', command: 'sh', args: [...gateway, '--url', server.url] };
  }
  return { mcpServers: out };
}

/** What a change records (`mcp_registry.changed`): how many servers and how many scopes of each kind name a list. */
export function mcpRegistryCounts(s: McpRegistrySettings): { servers: number; all: boolean; orgs: number; repos: number; machines: number } {
  return { servers: Object.keys(s.servers).length, all: s.all !== undefined, orgs: Object.keys(s.orgs).length, repos: Object.keys(s.repos).length, machines: Object.keys(s.machines).length };
}

/** Which of the two MCP controls are on for a job's work. */
export interface McpControlsOn { mcpRegistry: boolean; toolPinning: boolean }

/**
 * A job's MCP config file and the variable that names it. With `mcpRegistry` on: the allowed servers' definitions, none
 * when no scope allows one. With `toolPinning` on too: each local and Streamable HTTP one behind the pin gateway (`pinning` true: the caller
 * places the gateway beside the file). With `toolPinning` on and `mcpRegistry` off: no server, as no definition is the
 * hopper's to pin. Nothing while both are off: the agent starts as before.
 */
export function jobMcpConfig(on: McpControlsOn, s: McpRegistrySettings, at: McpRegistryAt): { files: Record<string, string>; paths: Record<string, string>; pinning: boolean } {
  if (!on.mcpRegistry && !on.toolPinning) return { files: {}, paths: {}, pinning: false };
  const names = on.mcpRegistry ? allowedMcpServers(s, at).servers : [];
  const config = on.toolPinning ? pinnedMcpConfigOf(s, names) : mcpConfigOf(s, names);
  return { files: { [MCP_CONFIG_FILE]: JSON.stringify(config) }, paths: { [MCP_CONFIG_VARIABLE]: MCP_CONFIG_FILE }, pinning: on.toolPinning };
}
