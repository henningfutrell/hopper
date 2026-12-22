// The health of the MCP registry's servers (issue #3456 part 3, design.md "Shared tools attached to jobs"). Pure. A check
// contacts a remote server from the hopper, or starts a stdio server on each machine its jobs run on, and lists its tools.
// A server attached to jobs whose last check failed is left out of a job that starts, or fails it, as the setting says.
import { needsVault } from './mcp-env.ts';
import { commandNeeds } from './mcp-presets.ts';
import type { McpRegistrySettings, McpServer } from './mcp-registry.ts';
import type { MachineSnapshot } from './types.ts';

/** `unchecked`: the check could not say, and why; such a server is given to jobs as before. */
export type McpCheckState = 'reachable' | 'failing' | 'unchecked';

/**
 * A server's last check. `machine`: where a stdio server was started; absent: a remote server, contacted by the hopper.
 * `tools`: the names it listed. `since`: when it was first found in this state.
 */
export interface McpCheck { server: string; machine?: string; state: McpCheckState; why?: string; tools?: string[]; at: string; since: string }

/**
 * The knobs: `everyMinutes`, how often a server is checked (0: only when a person asks); `onFailing`, what a failing attached
 * server does to a job that starts: `leave-out`, the job runs without it; `fail-job`, the job fails.
 */
export interface McpHealthSettings { everyMinutes: number; onFailing: 'leave-out' | 'fail-job' }
export const DEFAULT_MCP_HEALTH: McpHealthSettings = { everyMinutes: 15, onFailing: 'leave-out' };
export const MAX_MCP_HEALTH_MINUTES = 24 * 60;

/** The settings as kept, over the defaults; a value out of bounds is the default. */
export function mcpHealthSettingsOf(s: Partial<McpHealthSettings> | undefined): McpHealthSettings {
  const n = s?.everyMinutes;
  return {
    everyMinutes: typeof n === 'number' && Number.isInteger(n) && n >= 0 && n <= MAX_MCP_HEALTH_MINUTES ? n : DEFAULT_MCP_HEALTH.everyMinutes,
    onFailing: s?.onFailing === 'fail-job' ? 'fail-job' : 'leave-out',
  };
}

/** `GET /api/mcp-registry`'s `health`, and the answer of a check. */
export interface McpHealthView { settings: McpHealthSettings; checks: McpCheck[] }

/** What a check of a stdio server found on its machine (src/executors/mcp-probe.ts). `problem`: the check itself could not run. */
export type McpProbeFound =
  | { problem: string }
  | { noNode: true; command: boolean }
  | { node: string; command: boolean; tools?: string[]; error?: string };

/** What the check of a stdio server is given: `start` false, only its command and its Node.js are looked at. */
export interface McpProbeSpec { command: string; args: string[]; env: Record<string, string>; start: boolean }

type Stdio = Extract<McpServer, { type: 'stdio' }>;

/** The check of a stdio server: one that needs a vault secret is not started, as the vault gives a secret only to a job. */
export function probeSpecOf(s: Stdio): McpProbeSpec {
  const env = Object.fromEntries(Object.entries(s.env ?? {}).flatMap(([n, v]) => ('value' in v ? [[n, v.value]] : [])));
  return { command: s.command, args: s.args, env, start: !needsVault(s.env) };
}

type Verdict = Pick<McpCheck, 'state' | 'why' | 'tools'>;

/** What `found` says of the server, in plain words. */
export function verdictOf(s: Stdio, machine: string, found: McpProbeFound): Verdict {
  if ('problem' in found) return { state: 'unchecked', why: `the check did not run on ${machine}: ${found.problem}` };
  const needs = commandNeeds(s.command);
  if (!found.command) return { state: 'failing', why: `${machine} has no command ${s.command}${needs ? `: install ${needs.install} there` : ''}` };
  const node = needs?.node('noNode' in found ? undefined : found.node);
  if (node) return { state: 'failing', why: `${s.command} on ${machine} ${node}` };
  if ('noNode' in found) return { state: 'unchecked', why: `${machine} has the command, but no Node.js, which the check needs` };
  if (found.error !== undefined) return { state: 'failing', why: `on ${machine}: ${found.error}` };
  if (!found.tools) return { state: 'unchecked', why: `${machine} has the command; the server was not started, as it needs a vault secret, which only a job gets` };
  return { state: 'reachable', tools: found.tools };
}

/** One check to make: a remote server's, or a stdio server's on one machine. */
export interface McpCheckTarget { server: string; machine?: MachineSnapshot }

/** Whether a stdio server's jobs can run on `m`, and the hopper can start it there. */
function checkable(s: McpRegistrySettings, name: string, def: Stdio, m: MachineSnapshot): boolean {
  const list = s.machines[m.id];
  return m.online && !m.windows && m.containerImage === undefined && (list === undefined || list.includes(name)) && (!needsVault(def.env) || m.template !== undefined);
}

/**
 * The checks of the servers `names`. A schedule (`scheduled`) starts a stdio server only when it is attached to jobs: each
 * start is a process on each machine.
 */
export function checkTargets(s: McpRegistrySettings, machines: readonly MachineSnapshot[], names: readonly string[], scheduled: boolean): McpCheckTarget[] {
  return names.flatMap((server): McpCheckTarget[] => {
    const def = Object.hasOwn(s.servers, server) ? s.servers[server]! : undefined;
    if (!def) return [];
    if (def.type !== 'stdio') return [{ server }];
    return scheduled && !def.attach ? [] : machines.filter((m) => checkable(s, server, def, m)).map((machine) => ({ server, machine }));
  });
}
