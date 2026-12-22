// The environment of a stdio server of the MCP registry (issue #3456 part 2, design.md "Shared tools attached to jobs").
// Pure. Each variable is a plain value, a vault secret, or the path of a file that holds a vault secret. The agent's config
// names none of them: it starts `hopper-mcp-env` (src/github-proxy/mcp-env-script.ts), which reads them from a file beside
// the job's token, asks the vault's helper for the secrets, and starts the server with them. A vault secret goes to a job
// only as every one does: on a box whose template gives it, after the job's vault grant.

/** One variable: its value, the vault secret it holds, or the vault secret in the file it names. */
export type McpEnvValue = { value: string } | { secret: string } | { file: string };
export type McpEnv = Record<string, McpEnvValue>;

/** The launcher and what it reads, beside the job's MCP config; the variable that names the launcher on the machine. */
export const MCP_ENV_CLIENT_FILE = 'hopper/mcp-env.mjs';
export const MCP_ENV_FILE = 'hopper/mcp-env.json';
export const MCP_ENV_CLIENT_VARIABLE = 'HOPPER_MCP_ENV';
/** The variables the launcher needs of the job's: codex passes its servers only those its config names. */
export const MCP_ENV_VARIABLES = [MCP_ENV_CLIENT_VARIABLE, 'HOPPER_SECRET', 'HOPPER_TOKEN_FILE'] as const;

/** Why a server that needs a vault secret is left out of a job off a box. */
export const NO_VAULT_HERE = 'it needs a vault secret, and the vault gives one only to a job on a box of a sandbox template';

const ENV_NAME = /^[A-Za-z_][A-Za-z0-9_]{0,127}$/;

/** Why a server's variables cannot be kept, or undefined when they can. */
export function mcpEnvProblem(env: McpEnv): string | undefined {
  for (const [name, v] of Object.entries(env)) {
    if (!ENV_NAME.test(name)) return `a variable is letters, digits or _, and starts with no digit, not ${JSON.stringify(name)}`;
    if (name.startsWith('HOPPER_')) return `the hopper sets the variables that start with HOPPER_ itself: not ${name}`;
    if ('value' in v && v.value === '') return `give ${name} a value`;
  }
  return undefined;
}

/** Whether any of the variables needs the vault. */
export const needsVault = (env: McpEnv | undefined): boolean => Object.values(env ?? {}).some((v) => !('value' in v));

/** A server's command behind the launcher: only its name and its own command. */
export const launched = (name: string, command: string, args: readonly string[]): { command: string; args: string[] } =>
  ({ command: 'sh', args: ['-c', `exec node "$${MCP_ENV_CLIENT_VARIABLE}" "$@"`, 'hopper-mcp-env', name, command, ...args] });
