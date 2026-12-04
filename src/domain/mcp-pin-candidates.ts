// Pins on first use (issue #3176 part 17, design.md "Pins on first use"). Pure. While `toolPinning` is on, the pin gateway
// leaves out a tool with no pin and tells the hopper its hash (`job.mcp_tool_refused`, part 14). Those hashes are the tool's
// pin candidates. An admin accepts them through the UI session, and they become the tools' pins in the MCP registry. A job
// never sets a pin: what it saw is only offered to a person. A tool seen with more than one hash is in conflict, and is not
// accepted this way: the admin saves the pin they trust with the whole registry.
import type { McpRegistrySettings } from './mcp-registry.ts';

/** One hash a job's pin gateway saw for a tool and left out: a `left_out` record with a tool and a hash. */
export interface McpPinSeen { server: string; tool: string; hash: string; jobId?: string | undefined; at: string }

/** A tool of a registry server with no pin, and each hash jobs saw for it: how many jobs, and when first. Oldest first. */
export interface McpPinCandidate { server: string; tool: string; hashes: { hash: string; jobs: number; firstAt: string }[] }

/** At most this many pins for one server, as the registry's save allows. */
export const MCP_PINS_MAX = 500;

/** The candidates: the tools of the registry's servers with no pin that jobs saw, by server then tool. */
export function mcpPinCandidates(s: McpRegistrySettings, seen: readonly McpPinSeen[]): McpPinCandidate[] {
  const tools = new Map<string, Map<string, { jobs: Set<string>; firstAt: string }>>();
  for (const e of seen) {
    const server = Object.hasOwn(s.servers, e.server) ? s.servers[e.server]! : undefined;
    if (!server || (server.pins && Object.hasOwn(server.pins, e.tool))) continue;
    const key = JSON.stringify([e.server, e.tool]);
    const hashes = tools.get(key) ?? new Map<string, { jobs: Set<string>; firstAt: string }>();
    tools.set(key, hashes);
    const h = hashes.get(e.hash) ?? { jobs: new Set<string>(), firstAt: e.at };
    hashes.set(e.hash, h);
    h.jobs.add(e.jobId ?? '');
    if (e.at < h.firstAt) h.firstAt = e.at;
  }
  return [...tools].map(([key, hashes]) => {
    const [server, tool] = JSON.parse(key) as [string, string];
    const list = [...hashes].map(([hash, h]) => ({ hash, jobs: h.jobs.size, firstAt: h.firstAt })).sort((a, b) => a.firstAt.localeCompare(b.firstAt) || a.hash.localeCompare(b.hash));
    return { server, tool, hashes: list };
  }).sort((a, b) => a.server.localeCompare(b.server) || a.tool.localeCompare(b.tool));
}

export type AcceptedMcpPins = { registry: McpRegistrySettings; accepted: string[] } | { refused: 404 | 409; error: string };

/**
 * The registry with the candidates of `server` as its tools' pins: the tools named, else every candidate with one hash.
 * 404: no such server, or a tool named that is no candidate; 409: a tool named in conflict, nothing to accept, or too many pins.
 */
export function acceptMcpPins(s: McpRegistrySettings, candidates: readonly McpPinCandidate[], server: string, tools?: readonly string[]): AcceptedMcpPins {
  const def = Object.hasOwn(s.servers, server) ? s.servers[server]! : undefined;
  if (!def) return { refused: 404, error: `the MCP registry has no server ${server}` };
  const own = candidates.filter((c) => c.server === server);
  let take: McpPinCandidate[];
  if (tools === undefined) {
    take = own.filter((c) => c.hashes.length === 1);
    if (take.length === 0) return { refused: 409, error: `nothing to accept for ${server}: no job saw a tool of it with no pin and one hash` };
  } else {
    take = [];
    for (const tool of new Set(tools)) {
      const c = own.find((x) => x.tool === tool);
      if (!c) return { refused: 404, error: `no job saw tool ${tool} of ${server} with no pin` };
      if (c.hashes.length > 1) return { refused: 409, error: `jobs saw tool ${tool} of ${server} with ${c.hashes.length} hashes: save the pin you trust with the whole registry` };
      take.push(c);
    }
  }
  const pins = { ...def.pins, ...Object.fromEntries(take.map((c) => [c.tool, c.hashes[0]!.hash])) };
  if (Object.keys(pins).length > MCP_PINS_MAX) return { refused: 409, error: `${server} would have more than ${MCP_PINS_MAX} pins` };
  return { registry: { ...s, servers: { ...s.servers, [server]: { ...def, pins } } }, accepted: take.map((c) => c.tool).sort() };
}
