// What a job's agent was given of the MCP registry's attached servers (issue #3456, design.md "Shared tools attached to
// jobs"): recorded on the job at a start, and at a turn or a resume only when it is not what the job's last record says.
import type { McpServerLeftOut } from '../domain/mcp-registry.ts';
import type { Harness } from '../domain/usage-events.ts';
import type { EngineContext } from './context.ts';

export function recordMcpServers(c: Pick<EngineContext, 'store'>, jobId: string, harness: Harness, given: string[], leftOut: McpServerLeftOut[]): void {
  const data = { harness, given, leftOut };
  const key = (d: typeof data): string => JSON.stringify([d.harness, d.given, d.leftOut.map((l) => [l.server, l.why])]);
  const last = c.store.events.recent(1, ['job.mcp_servers_attached'], jobId)[0]?.data as typeof data | undefined;
  if (last && key(last) === key(data)) return;
  c.store.events.append({ type: 'job.mcp_servers_attached', jobId, data });
}
