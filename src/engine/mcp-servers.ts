// What a job's agent was given of the MCP registry's servers, and which of their tools it called (issue #3456, design.md
// "Shared tools attached to jobs"). The servers are recorded on the job at a start, and at a turn or a resume only when they
// are not what the job's last record says; `only`: a security control holds the agent to them. Each tool is recorded once.
import type { McpToolCalled } from '../domain/mcp-called.ts';
import type { McpServerLeftOut } from '../domain/mcp-registry.ts';
import type { Harness } from '../domain/usage-events.ts';
import type { EngineContext } from './context.ts';

type Servers = { harness: Harness; given: string[]; leftOut: McpServerLeftOut[]; only?: true };

/** At most this many tools are recorded for one job. */
export const TOOLS_KEPT = 100;
/** How many of a job's records of its servers are read: each is a change. */
const SERVERS_READ = 50;

export function recordMcpServers(c: Pick<EngineContext, 'store'>, jobId: string, harness: Harness, given: string[], leftOut: McpServerLeftOut[], only = false): void {
  const data: Servers = { harness, given, leftOut, ...(only ? { only: true } : {}) };
  const key = (d: Servers): string => JSON.stringify([d.harness, d.given, d.leftOut.map((l) => [l.server, l.why]), d.only === true]);
  const last = c.store.events.recent(1, ['job.mcp_servers_attached'], jobId)[0]?.data as Servers | undefined;
  if (last && key(last) === key(data)) return;
  c.store.events.append({ type: 'job.mcp_servers_attached', jobId, data });
}

/** Every server the job's agent was given, at any of its starts: its session log holds all of them. */
export const givenMcpServers = (c: Pick<EngineContext, 'store'>, jobId: string): string[] =>
  [...new Set(c.store.events.recent(SERVERS_READ, ['job.mcp_servers_attached'], jobId).flatMap((e) => (e.data as Servers).given))];

/** The tools called that the job has no record of yet, in one event; none when there is nothing new. */
export function recordMcpTools(c: Pick<EngineContext, 'store'>, jobId: string, tools: readonly McpToolCalled[]): void {
  if (tools.length === 0) return;
  const name = (t: McpToolCalled): string => `${t.server} ${t.tool}`;
  const before = new Set(c.store.events.recent(TOOLS_KEPT, ['job.mcp_tools_called'], jobId).flatMap((e) => (e.data as { tools: McpToolCalled[] }).tools.map(name)));
  const fresh = tools.filter((t) => !before.has(name(t))).slice(0, Math.max(0, TOOLS_KEPT - before.size));
  if (fresh.length > 0) c.store.events.append({ type: 'job.mcp_tools_called', jobId, data: { tools: fresh } });
}
