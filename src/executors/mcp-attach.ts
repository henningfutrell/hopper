// The registry servers attached to a job (issue #3456, design.md "Shared tools attached to jobs"), given to its agent CLI
// for the one run, beside the servers the agent has already: Claude Code takes their config file, codex `-c` overrides,
// opencode its config text (`OPENCODE_CONFIG_CONTENT`, which merges over its config files), omp a plugin directory. The
// machine's or the user's own config is never edited. The relay's header is the job's proxy token: Claude and omp read it
// from the job's config file; for codex and opencode a shell reads the token file into a variable just before the CLI
// starts, so the token is in no argument. A server the CLI cannot take is left out, with why, and the job runs without it.
import { dirname } from 'node:path';
import { MCP_ATTACH_SERVERS_VARIABLE, MCP_ATTACH_VARIABLE, MCP_FAIL_JOB_VARIABLE, MCP_LEFT_OUT_VARIABLE, MCP_RELAY_TOKEN_HEADER, type AttachedMcpServer, type McpServerLeftOut } from '../domain/mcp-registry.ts';
import { PROXY_TOKEN_VARIABLE } from '../github-proxy/script.ts';
import type { PrintAgent } from './print-agents.ts';
import { OPENCODE_CONFIG_VARIABLE } from './print-model-proxy.ts';

/** The variable the launcher puts the job's proxy token in, for codex's and opencode's config to name. */
export const MCP_TOKEN_VARIABLE = 'HOPPER_MCP_TOKEN';
const EXEC = ['sh', '-c', `${MCP_TOKEN_VARIABLE}="$(cat "$${PROXY_TOKEN_VARIABLE}")" exec "$@"`, 'hopper-mcp'];

/** How a run takes its attached servers: arguments and variables for the CLI, the launcher before its command, and what it got. */
export interface AttachedMcp { args: string[]; env: Record<string, string>; exec: string[]; given: string[]; leftOut: McpServerLeftOut[] }

const NO_SSE = 'it takes no legacy SSE server';
/** Why a CLI takes a server not at all; undefined: it takes it. */
const refusedBy: Readonly<Record<PrintAgent, (s: AttachedMcpServer) => string | undefined>> = {
  claude: () => undefined, omp: () => undefined,
  codex: (s) => (s.type === 'sse' ? `codex: ${NO_SSE}` : undefined),
  opencode: (s) => (s.type === 'sse' ? `opencode: ${NO_SSE}` : undefined),
  // Its MCP servers come only from ~/.cursor/mcp.json or the repository's .cursor/mcp.json, which the hopper does not edit.
  'cursor-agent': () => 'cursor-agent takes no MCP server for one run only',
};

/** The prefix of an attached server's name in codex's config. */
export const CODEX_SERVER_PREFIX = 'hopper-';

/** A TOML basic string: JSON's escapes are TOML's, but for DEL, which JSON leaves as it is. */
const toml = (s: string): string => JSON.stringify(s).replaceAll('\u007f', '\\u007f');

/**
 * codex's override of one server. Its name gets a prefix: codex merges an override into the machine's own server of the same
 * name, and does not start when the two are of different kinds. codex passes a server few of its own variables: `env_vars`
 * names the ones a launcher reads (issue #3456 part 2).
 */
function codexArgs(s: AttachedMcpServer): string[] {
  const def = s.type === 'stdio' ? `command=${toml(s.command)},args=[${s.args.map(toml).join(',')}]${s.env ? `,env_vars=[${s.env.map(toml).join(',')}]` : ''}`
    : `url=${toml(s.url)}${s.relay ? `,env_http_headers={"${MCP_RELAY_TOKEN_HEADER}"="${MCP_TOKEN_VARIABLE}"}` : ''}`;
  return ['-c', `mcp_servers.${CODEX_SERVER_PREFIX}${s.name}={${def}}`];
}

type Json = Record<string, unknown>;
const obj = (v: unknown): Json => (v && typeof v === 'object' && !Array.isArray(v) ? v as Json : {});

/** opencode's config text with the servers set over `given` (the model proxy's or the payload's, when JSON). */
function opencodeConfig(servers: readonly AttachedMcpServer[], given: string | undefined): string {
  let config: Json = {};
  try { config = obj(given ? JSON.parse(given) : {}); } catch { /* not JSON: opencode would refuse it too; ours stands alone */ }
  const mcp = obj(config.mcp);
  const ours = Object.fromEntries(servers.map((s) => [s.name, s.type === 'stdio' ? { type: 'local', command: [s.command, ...s.args] }
    : { type: 'remote', url: s.url, ...(s.relay ? { headers: { [MCP_RELAY_TOKEN_HEADER]: `{env:${MCP_TOKEN_VARIABLE}}` }, oauth: false } : {}) }]));
  return JSON.stringify({ ...config, mcp: { ...mcp, servers: { ...obj(mcp.servers), ...ours } } });
}

/** How `agent`'s run takes the servers attached to its job, given the job's variables, and what the hopper or the CLI left out; undefined: none is attached. */
export function attachedMcp(agent: PrintAgent, env: Readonly<Record<string, string | undefined>>, opencodeGiven?: string): AttachedMcp | undefined {
  const path = env[MCP_ATTACH_VARIABLE], text = env[MCP_ATTACH_SERVERS_VARIABLE];
  const taken: AttachedMcpServer[] = [], leftOut = JSON.parse(env[MCP_LEFT_OUT_VARIABLE] || '[]') as McpServerLeftOut[];
  if (!path || !text) return leftOut.length > 0 ? { args: [], env: {}, exec: [], given: [], leftOut } : undefined;
  for (const s of JSON.parse(text) as AttachedMcpServer[]) {
    const why = refusedBy[agent](s);
    if (why === undefined) taken.push(s); else leftOut.push({ server: s.name, why });
  }
  const out: AttachedMcp = { args: [], env: {}, exec: [], given: taken.map((s) => s.name), leftOut };
  if (taken.length === 0) return out;
  if (agent === 'claude') return { ...out, args: ['--mcp-config', path] };
  if (agent === 'omp') return { ...out, args: [`--plugin-dir=${dirname(path)}`] };
  const exec = taken.some((s) => s.type !== 'stdio' && s.relay) ? EXEC : [];
  if (agent === 'codex') return { ...out, args: taken.flatMap(codexArgs), exec };
  return { ...out, env: { [OPENCODE_CONFIG_VARIABLE]: opencodeConfig(taken, opencodeGiven) }, exec };
}

/** Why the job does not start: an attached server failed its last check, and the setting fails the job (issue #3456 part 3). Only a first start is asked. */
export const mcpFailsJob = (env: Readonly<Record<string, string | undefined>>): string | undefined => env[MCP_FAIL_JOB_VARIABLE] || undefined;
