// One tool call to a server of the user's MCP registry, by the hopper itself (issue #3164 part 12, design.md "Signals:
// MCP-backed sources"): what an `mcp-signals` job source reads its Signals with. Only a Streamable HTTP server: a local
// command would run on the hopper's host, and the legacy SSE transport is left to the agents. The server's header secrets
// (issue #3176 part 15) are opened here, in the hopper's own process, as at the relay; they go to the server only. No
// redirect is followed. A server with pins (issue #3176 part 8) is called only when the tool's definition, as the server
// lists it now, holds its pin. MCP is spoken by the official SDK's client.
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import type { McpRegistrySettings } from '../domain/mcp-registry.ts';
import { mcpToolHash, type McpToolAnswer, type McpToolCaller } from '../domain/signal-mcp.ts';
import type { McpSecrets } from './mcp-secrets.ts';

/** How long one call (its connect, its list of tools, the call itself) may take. */
const TIMEOUT_MS = 30_000;

export function createMcpToolCaller(o: { registry: () => McpRegistrySettings; secrets: Pick<McpSecrets, 'headers'>; timeoutMs?: number }): McpToolCaller {
  const timeout = o.timeoutMs ?? TIMEOUT_MS;
  return {
    async call(server, tool, args) {
      const registry = o.registry();
      const def = Object.hasOwn(registry.servers, server) ? registry.servers[server] : undefined;
      if (!def) throw new Error(`the MCP registry has no server ${server}`);
      if (def.type !== 'http') throw new Error(`server ${server} is no Streamable HTTP server: an MCP-backed source calls only one`);
      const secrets = o.secrets.headers(registry, server);
      if ('missing' in secrets) throw new Error(`the secret of header ${secrets.missing} of server ${server}: ${secrets.why}`);
      const transport = new StreamableHTTPClientTransport(new URL(def.url), {
        requestInit: { headers: secrets.headers },
        fetch: (url, init) => fetch(url, { ...init, redirect: 'manual' }),
      });
      const client = new Client({ name: 'hopper', version: '1.0.0' });
      try {
        await client.connect(transport, { timeout });
        if (def.pins) await holdsPin(client, server, tool, def.pins, timeout);
        return await client.callTool({ name: tool, arguments: args }, undefined, { timeout }) as McpToolAnswer;
      } finally {
        await client.close().catch(() => undefined);
      }
    },
  };
}

/** Throws unless the server lists `tool` and its definition's hash is its pin. */
async function holdsPin(client: Client, server: string, tool: string, pins: Record<string, string>, timeout: number): Promise<void> {
  const pin = Object.hasOwn(pins, tool) ? pins[tool] : undefined;
  if (pin === undefined) throw new Error(`tool ${tool} of server ${server} has no pin, and the server has pins: an admin pins it in the MCP registry`);
  let cursor: string | undefined;
  for (let page = 0; page < 20; page++) {
    const listed = await client.listTools(cursor ? { cursor } : undefined, { timeout });
    const found = listed.tools.find((t) => t.name === tool);
    if (found) {
      if (mcpToolHash(found) !== pin) throw new Error(`tool ${tool} of server ${server} does not hold its pin: its definition changed`);
      return;
    }
    cursor = listed.nextCursor;
    if (!cursor) break;
  }
  throw new Error(`server ${server} lists no tool ${tool}`);
}
