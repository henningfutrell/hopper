// The MCP registry (issue #3176 part 7, design.md "MCP registry verification"). Pure. The MCP servers the user's admin
// allows, each defined once by the hopper, and which of them each org, repository or machine may use. With the
// `mcpRegistry` security control on for a job, its agent starts with the allowed servers' definitions as its only MCP
// config: a server the repository's `.mcp.json`, the machine's own config or the instance's arguments name is not
// loaded. With the control off (the default), only a server marked `attach` (issue #3456, design.md "Shared tools attached
// to jobs") is given to a job whose scope allows it, beside the servers its agent has already; with none, the agent starts
// as it did before.
import { MCP_ENV_CLIENT_FILE, MCP_ENV_CLIENT_VARIABLE, MCP_ENV_FILE, MCP_ENV_VARIABLES, NO_VAULT_HERE, launched, needsVault, type McpEnv } from './mcp-env.ts';
import type { SystemSecretName } from './vault.ts';

/**
 * One MCP server as the hopper defines it: a local command, or a remote URL. No secret: a local command's `env` (issue #3456
 * part 2, mcp-env.ts) holds plain values and the names of vault secrets; a Streamable HTTP
 * server's `headers` (part 15, design.md "MCP server secrets") are only names, each value a system secret the hopper keeps
 * and adds at its relay, never in the agent's config. The
 * `pins` of a local command (part 8, design.md "MCP tool pinning") or a Streamable HTTP server (part 13): each tool's name
 * → the SHA-256 of its definition, read only while the `toolPinning` control is on. A legacy SSE server takes them too
 * (part 16, design.md "MCP tool pinning of SSE servers"), but no headers. `attach` (issue #3456): given to each job whose
 * scope allows it, with the `mcpRegistry` control off too; absent: only while the control is on.
 */
export type McpServer = { attach?: boolean | undefined } & (
  | { type: 'stdio'; command: string; args: string[]; env?: McpEnv | undefined; pins?: Record<string, string> | undefined }
  | { type: 'http'; url: string; pins?: Record<string, string> | undefined; headers?: string[] | undefined }
  | { type: 'sse'; url: string; pins?: Record<string, string> | undefined });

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

/** A tool's name the hopper records: MCP's own form of a name. */
export const MCP_TOOL_NAME = /^[A-Za-z0-9_./-]{1,128}$/;

/** The job's MCP config file, beside its proxy token, and the variable that names it on the machine. */
export const MCP_CONFIG_FILE = 'hopper/mcp.json';
export const MCP_CONFIG_VARIABLE = 'HOPPER_MCP_CONFIG';
/** The names of the servers in that file (a JSON list), for the agent CLI's start to record on the job (issue #3456 part 5). */
export const MCP_SERVERS_VARIABLE = 'HOPPER_MCP_SERVERS';

/**
 * The attached servers' config (issue #3456), used while the agent keeps its own servers: a plugin directory in Claude Code's
 * form, whose `.mcp.json` Claude takes as an `--mcp-config` and omp with its directory. The variable names that file.
 */
export const MCP_ATTACH_FILE = 'hopper/mcp-attach/.mcp.json';
export const MCP_ATTACH_PLUGIN_FILE = 'hopper/mcp-attach/.claude-plugin/plugin.json';
export const MCP_ATTACH_VARIABLE = 'HOPPER_MCP_ATTACH';
/** That plugin's name: omp names each of its servers `<plugin>:<server>`. */
export const MCP_ATTACH_PLUGIN = 'hopper-tools';
/** The attached servers as JSON (`AttachedMcpServer[]`), for an agent CLI that takes them another way. No token, no secret. */
export const MCP_ATTACH_SERVERS_VARIABLE = 'HOPPER_MCP_ATTACH_SERVERS';
/**
 * An attached server as an executor reads it; `relay`: its URL is the hopper's relay, which needs the job's token; `env`: the
 * names of the job's variables its launcher reads (mcp-env.ts).
 */
export type AttachedMcpServer = { name: string } & ({ type: 'stdio'; command: string; args: string[]; env?: string[] } | { type: 'http' | 'sse'; url: string; relay?: true });
/** An attached server a job's agent was not given, and why. */
export interface McpServerLeftOut { server: string; why: string }
/** The attached servers the hopper itself left out (`McpServerLeftOut[]`, JSON), for the agent CLI's start to record. */
export const MCP_LEFT_OUT_VARIABLE = 'HOPPER_MCP_LEFT_OUT';
/** Why the job's first start fails: an attached server failed its last check, and the setting says so (issue #3456 part 3). */
export const MCP_FAIL_JOB_VARIABLE = 'HOPPER_MCP_FAIL_JOB';

/** A server as the agent's config gives it: never its pins or a secret; a relayed one with the job's token only. */
export type McpConfigServer =
  | { type: 'stdio'; command: string; args: string[] }
  | { type: 'http' | 'sse'; url: string; headers?: Record<string, string> };

/** The hopper's relay of a server that needs secrets (part 15): its path, and the header that carries the job's proxy token. */
export const JOB_MCP_PATH = '/job/mcp';
export const MCP_RELAY_TOKEN_HEADER = 'x-hopper-job-token';
/** Where a job reaches the relay: the hopper's URL for its machine, and the job's proxy token. */
export interface McpRelay { url: string; token: string }
export const mcpRelayUrl = (hopper: string, server: string): string => `${hopper.replace(/\/+$/, '')}${JOB_MCP_PATH}/${server}`;

/** A header a server's secret goes in: a plain name, with no dot (its secret's name is `mcp-header.<server>.<header>`). */
export const MCP_HEADER_NAME = /^[A-Za-z0-9-]{1,64}$/;
/** Headers the relay sets itself, or that belong to one connection: never a secret's. */
const RESERVED_HEADERS = new Set(['host', 'content-length', 'content-type', 'accept', 'accept-encoding', 'content-encoding', 'connection', 'keep-alive', 'transfer-encoding', 'upgrade', 'te', 'trailer', 'expect', 'cookie', 'mcp-session-id', 'mcp-protocol-version', 'last-event-id', MCP_RELAY_TOKEN_HEADER]);

/** Why a server's header names cannot be kept, or undefined when they can. */
export function mcpHeaderProblem(headers: readonly string[]): string | undefined {
  for (const h of headers) {
    if (!MCP_HEADER_NAME.test(h)) return `a header is 1 to 64 letters, digits or -, not ${JSON.stringify(h)}`;
    const lower = h.toLowerCase();
    if (RESERVED_HEADERS.has(lower) || lower.startsWith('proxy-')) return `the relay sets ${lower} itself: it cannot be a secret`;
  }
  return undefined;
}

/** The system secret that holds a server's header value. */
export const mcpHeaderSecret = (server: string, header: string): SystemSecretName => `mcp-header.${server}.${header.toLowerCase()}`;

/** Whether a server reaches the agent through the hopper's relay: a Streamable HTTP one with secrets. */
const relayed = (server: McpServer): boolean => server.type === 'http' && (server.headers?.length ?? 0) > 0;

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

/** A server as it is kept: its headers in lowercase, sorted, absent when none, as an empty `env`; `attach` only when it is on. */
function normalServer({ attach, ...v }: McpServer): McpServer {
  const on = attach ? { attach } : {};
  if (v.type === 'stdio' && v.env && Object.keys(v.env).length === 0) { const { env: _none, ...rest } = v; return { ...rest, ...on }; }
  if (v.type !== 'http' || v.headers === undefined) return { ...v, ...on };
  const { headers, ...rest } = v;
  return { ...rest, ...(headers.length > 0 ? { headers: sortedUnique(headers.map((h) => h.toLowerCase())) } : {}), ...on };
}

/** The registry as it is kept: orgs and repositories in lowercase, each list sorted with no name twice. */
export function normalMcpRegistry(s: McpRegistrySettings): McpRegistrySettings {
  const servers = Object.fromEntries(Object.entries(s.servers).map(([n, v]) => [n, normalServer(v)]));
  return {
    servers, ...(s.all ? { all: sortedUnique(s.all) } : {}),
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

/** The servers given to work of `at.repo` on `at.machine` with the `mcpRegistry` control off (issue #3456): the allowed ones marked `attach`. */
export const attachedMcpServers = (s: McpRegistrySettings, at: McpRegistryAt): string[] => allowedMcpServers(s, at).servers.filter((n) => s.servers[n]!.attach);

/**
 * Whether work of `at.repo` on `at.machine` may use server `name` (the relay's check, part 15). With no machine known (a
 * job with no lane), its repository's list, or any machine's.
 */
export function mayUseMcpServer(s: McpRegistrySettings, name: string, at: McpRegistryAt): boolean {
  if (!Object.hasOwn(s.servers, name)) return false;
  if (at.machine !== undefined) return allowedMcpServers(s, at).servers.includes(name);
  return allowedMcpServers(s, at).servers.includes(name) || Object.keys(s.machines).some((m) => allowedMcpServers(s, { ...at, machine: m }).servers.includes(name));
}

/** How a local server is started: its command, behind the launcher when it has an environment (issue #3456 part 2). */
const commandOf = (name: string, s: Extract<McpServer, { type: 'stdio' }>): { command: string; args: string[] } =>
  (s.env ? launched(name, s.command, s.args) : { command: s.command, args: s.args });

/**
 * A server's definition as the agent's config gives it: its pins are the hopper's, never the agent's. A relayed one is the
 * hopper's relay with the job's token; with no relay it is left out (undefined): the hopper cannot add its secrets.
 */
function configOf(name: string, server: McpServer, relay: McpRelay | undefined): McpConfigServer | undefined {
  if (server.type === 'stdio') return { type: 'stdio', ...commandOf(name, server) };
  if (!relayed(server)) return { type: server.type, url: server.url };
  return relay ? { type: 'http', url: mcpRelayUrl(relay.url, name), headers: { [MCP_RELAY_TOKEN_HEADER]: relay.token } } : undefined;
}

/** The agent's MCP config of the allowed servers, in Claude Code's `--mcp-config` form. */
export function mcpConfigOf(s: McpRegistrySettings, names: readonly string[], relay?: McpRelay): { mcpServers: Record<string, McpConfigServer> } {
  return { mcpServers: Object.fromEntries(names.flatMap((n) => { const c = configOf(n, s.servers[n]!, relay); return c ? [[n, c]] : []; })) };
}

/** The `sh -c` line that runs the pin gateway from beside the job's MCP config: `$0` is a name, then the gateway's arguments. */
const PIN_GATEWAY = 'exec node "$(dirname "$HOPPER_MCP_CONFIG")/mcp-pin.mjs" "$@"';

/**
 * The agent's MCP config while `toolPinning` is on (part 8): each local server behind the pin gateway, with its pins (none:
 * every tool is refused), each Streamable HTTP server behind it too (part 13), reached by the gateway at its URL, and each
 * legacy SSE server (part 16), reached by the gateway over that transport.
 */
export function pinnedMcpConfigOf(s: McpRegistrySettings, names: readonly string[], relay?: McpRelay): { mcpServers: Record<string, McpConfigServer> } {
  const out: Record<string, McpConfigServer> = {};
  for (const n of names) {
    const server = s.servers[n]!;
    if (relayed(server) && !relay) continue;
    const gateway = ['-c', PIN_GATEWAY, 'hopper-mcp-pin', n, JSON.stringify(server.pins ?? {})];
    if (server.type === 'stdio') { const c = commandOf(n, server); out[n] = { type: 'stdio', command: 'sh', args: [...gateway, c.command, ...c.args] }; }
    // Part 15: a server with secrets is reached at the hopper's relay; the gateway sends the job's token from its token file.
    else if (relayed(server)) out[n] = { type: 'stdio', command: 'sh', args: [...gateway, '--relay', mcpRelayUrl(relay!.url, n)] };
    else out[n] = { type: 'stdio', command: 'sh', args: [...gateway, server.type === 'sse' ? '--sse' : '--url', server.url] };
  }
  return { mcpServers: out };
}

/** What a change records (`mcp_registry.changed`): how many servers and how many scopes of each kind name a list. */
export function mcpRegistryCounts(s: McpRegistrySettings): { servers: number; all: boolean; orgs: number; repos: number; machines: number } {
  return { servers: Object.keys(s.servers).length, all: s.all !== undefined, orgs: Object.keys(s.orgs).length, repos: Object.keys(s.repos).length, machines: Object.keys(s.machines).length };
}

const envOf = (s: McpRegistrySettings, name: string): McpEnv | undefined => { const v = s.servers[name]!; return v.type === 'stdio' ? v.env : undefined; };

/** What the hopper places for a job's MCP servers; `pinning`, `launcher`: the caller places that script beside them. */
export interface JobMcpConfig { files: Record<string, string>; paths: Record<string, string>; vars?: Record<string, string>; pinning: boolean; launcher?: true }

/** `c` with the environments of the servers `names` that have one, for the launcher (issue #3456 part 2). */
function withLauncher(c: JobMcpConfig, s: McpRegistrySettings, names: readonly string[]): JobMcpConfig {
  const envs = Object.fromEntries(names.flatMap((n) => { const env = envOf(s, n); return env ? [[n, env]] : []; }));
  if (Object.keys(envs).length === 0) return c;
  return { ...c, files: { ...c.files, [MCP_ENV_FILE]: JSON.stringify(envs) }, paths: { ...c.paths, [MCP_ENV_CLIENT_VARIABLE]: MCP_ENV_CLIENT_FILE }, launcher: true };
}

/** The attached servers' files and variables (issue #3456), from their config. */
function attachedConfig(s: McpRegistrySettings, config: { mcpServers: Record<string, McpConfigServer> }): JobMcpConfig {
  const servers = Object.entries(config.mcpServers).map(([name, c]): AttachedMcpServer => (c.type === 'stdio' ? { name, ...c, ...(envOf(s, name) ? { env: [...MCP_ENV_VARIABLES] } : {}) } : { name, type: c.type, url: c.url, ...(c.headers ? { relay: true } : {}) }));
  return {
    files: { [MCP_ATTACH_FILE]: JSON.stringify(config), [MCP_ATTACH_PLUGIN_FILE]: JSON.stringify({ name: MCP_ATTACH_PLUGIN, version: '1.0.0', description: 'The shared tools the hopper attached to this job.' }) },
    paths: { [MCP_ATTACH_VARIABLE]: MCP_ATTACH_FILE }, vars: { [MCP_ATTACH_SERVERS_VARIABLE]: JSON.stringify(servers) }, pinning: false,
  };
}

/** Which of the two MCP controls are on for a job's work. */
export interface McpControlsOn { mcpRegistry: boolean; toolPinning: boolean }

/** The attached servers whose last check failed for the job's machine, each with why (mcp-health.ts), and whether one fails the job. */
export interface McpFailing { servers: Readonly<Record<string, string>>; failJob: boolean }

/**
 * A job's MCP config file and the variable that names it. With `mcpRegistry` on: the allowed servers' definitions, none
 * when no scope allows one. With `toolPinning` on too: each one behind the pin gateway (`pinning` true: the caller
 * places the gateway beside the file). With `toolPinning` on and `mcpRegistry` off: only the attached servers (issue #3456),
 * as no other definition is the hopper's to pin. While both are off: the attached servers, in the file of
 * `MCP_ATTACH_VARIABLE`, which the agent takes beside its own; with none attached, nothing, and the agent starts as before. `relay`: where the job reaches the hopper's relay,
 * for a server with secrets (part 15); with none, such a server is left out. `vault`: the job has the vault's helper; with
 * none, an attached server that needs a vault secret is left out and told to the job (issue #3456 part 2). While a control is
 * on the agent's config stays the registry's: such a server is in it, and its launcher says why it does not start. `failing`:
 * an attached server whose last check failed is left out the same way, or fails the job (part 3).
 */
export function jobMcpConfig(on: McpControlsOn, s: McpRegistrySettings, at: McpRegistryAt, relay?: McpRelay, vault = false, failing: McpFailing = { servers: {}, failJob: false }): JobMcpConfig {
  const names = on.mcpRegistry ? allowedMcpServers(s, at).servers : attachedMcpServers(s, at);
  if (!on.mcpRegistry && !on.toolPinning) {
    const leftOut = names.flatMap((server): McpServerLeftOut[] => {
      if (!vault && needsVault(envOf(s, server))) return [{ server, why: NO_VAULT_HERE }];
      return Object.hasOwn(failing.servers, server) ? [{ server, why: `its last check failed: ${failing.servers[server]!}` }] : [];
    });
    const given = names.filter((n) => !leftOut.some((l) => l.server === n)), failed = leftOut.find((l) => Object.hasOwn(failing.servers, l.server));
    const c = given.length > 0 ? withLauncher(attachedConfig(s, mcpConfigOf(s, given, relay)), s, given) : { files: {}, paths: {}, pinning: false };
    return leftOut.length === 0 ? c : { ...c, vars: { ...c.vars, [MCP_LEFT_OUT_VARIABLE]: JSON.stringify(leftOut), ...(failing.failJob && failed ? { [MCP_FAIL_JOB_VARIABLE]: `the shared MCP server ${failed.server} is not usable: ${failed.why}` } : {}) } };
  }
  const config = on.toolPinning ? pinnedMcpConfigOf(s, names, relay) : mcpConfigOf(s, names, relay);
  return withLauncher({ files: { [MCP_CONFIG_FILE]: JSON.stringify(config) }, paths: { [MCP_CONFIG_VARIABLE]: MCP_CONFIG_FILE }, vars: { [MCP_SERVERS_VARIABLE]: JSON.stringify(Object.keys(config.mcpServers)) }, pinning: on.toolPinning }, s, names);
}
