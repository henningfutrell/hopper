// The index refreshes from the command line (issue #3456 part 4, design.md "Shared tools attached to jobs"): `hopper mcp
// refresh` lists them (GET /api/mcp-registry), `runs` prints one's runs with their output, and `save`, `run`, `grant`,
// `revoke` and `remove` are each POST /ui/api/mcp-registry/refresh, as on the API.
import { parseArgs } from 'node:util';
import { usage, type Call } from './cli-operator-call.ts';
import type { IndexRefreshRunsView, IndexRefreshView } from './domain/index-refresh.ts';
import type { McpEnv } from './domain/mcp-env.ts';

export const MCP_REFRESH_USAGE = `  hopper mcp refresh                                 the refreshes of shared indexes: indexed commit, landing commit, newest
                                                     run, and why one cannot run. Exit 1 while the newest run of one failed
  hopper mcp refresh save <server> <owner/name> [--template <t>] [--command <c>] [--scip <path>]...
                     [--env <N=value>]... [--secret <N=NAME>]... [--file <N=NAME>]... [--timeout <seconds>] [--on|--off]
                                                     after each new commit on the landing branch, run the refresh command on
                                                     a fresh checkout in a new sandbox of the template. A flag left out
                                                     keeps its value; --env, --secret and --file together replace them all
  hopper mcp refresh runs <server> <owner/name>      its runs, newest first, with their output
  hopper mcp refresh run <server> <owner/name>       run it now on the newest landing commit
  hopper mcp refresh grant|revoke <server> <owner/name>
                                                     give its runs the vault secrets its variables name, or take them back
  hopper mcp refresh remove <server> <owner/name>    remove it and its runs; the index stays`;

const LINE = 'mcp refresh | mcp refresh save <server> <owner/name> [flags] | mcp refresh runs|run|grant|revoke|remove <server> <owner/name>';
const ACTS = ['run', 'grant', 'revoke', 'remove'] as const;
const PATH = '/ui/api/mcp-registry/refresh';

/** `N=x` lines as variables, each made by `to`. */
const vars = (lines: string[] | undefined, to: (v: string) => McpEnv[string]): McpEnv => Object.fromEntries((lines ?? []).map((l) => {
  const at = l.indexOf('=');
  if (at < 1) throw usage(LINE);
  return [l.slice(0, at), to(l.slice(at + 1))];
}));

export function mcpRefreshCall(args: string[]): Call {
  const many = { type: 'string', multiple: true } as const;
  const { values, positionals } = parseArgs({ args, allowPositionals: true, options: {
    template: { type: 'string' }, command: { type: 'string' }, scip: many, env: many, secret: many, file: many, timeout: { type: 'string' }, on: { type: 'boolean' }, off: { type: 'boolean' },
  } });
  const [verb, server, repo, ...extra] = positionals, flags = Object.keys(values).length > 0;
  if (extra.length > 0 || (flags && verb !== 'save')) throw usage(LINE);
  if (verb === undefined) {
    const of = (r: unknown): IndexRefreshView[] => (r as { refreshes: IndexRefreshView[] }).refreshes;
    return { role: 'viewer', path: '/api/mcp-registry', pick: of, exit: (r) => (of(r).some((x) => x.on && x.lastRun?.outcome !== undefined && x.lastRun.outcome !== 'succeeded') ? 1 : 0) };
  }
  if (!server || !repo) throw usage(LINE);
  if (verb === 'runs') return { role: 'viewer', path: `/api/mcp-registry/refresh?${new URLSearchParams({ server, repo })}`, pick: (v) => (v as IndexRefreshRunsView).runs };
  if (verb === 'save') {
    const seconds = values.timeout === undefined ? undefined : Number(values.timeout);
    if ((values.on && values.off) || (seconds !== undefined && !Number.isInteger(seconds))) throw usage(LINE);
    const env = values.env || values.secret || values.file
      ? { ...vars(values.env, (value) => ({ value })), ...vars(values.secret, (secret) => ({ secret })), ...vars(values.file, (file) => ({ file })) } : undefined;
    const body = {
      action: 'save', server, repo, ...(values.template !== undefined ? { template: values.template } : {}), ...(values.command !== undefined ? { command: values.command } : {}),
      ...(values.scip ? { scip: values.scip } : {}), ...(env ? { env } : {}), ...(seconds !== undefined ? { timeoutSeconds: seconds } : {}), ...(values.on || values.off ? { on: values.on === true } : {}),
    };
    return { role: 'admin', path: PATH, body: async () => body };
  }
  const act = ACTS.find((a) => a === verb);
  if (!act) throw usage(LINE);
  return { role: 'admin', path: PATH, body: async () => ({ action: act, server, repo }) };
}
