// mcp-signals: an MCP-backed signal source (issue #3164 part 12, design.md "Signals: MCP-backed sources"). Each instance
// names a Streamable HTTP server of the user's MCP registry (`server`), one of its tools (`tool`) and that tool's
// `arguments`. At each sync the hopper calls the tool, with the server's header secrets, and keeps each item of its answer —
// the hopper's own delivery JSON, in `structuredContent.signals` or a text block — as a pending Signal, once per its id; each
// is a request card in Intake, and a person's Approve, or a Signal rule that approves, makes its job. Off until an instance
// is added to the plugins config.
import { createMcpSignalSource } from '../../../sources/mcp-signals.ts';
import { MCP_SERVER_NAME } from '../../../domain/mcp-registry.ts';
import { MCP_SIGNALS } from '../../../domain/signal-mcp.ts';
import type { PluginDefinition } from '../../sdk.ts';

export interface McpSignalsOptions { enabled: boolean; server: string; tool: string; arguments: Record<string, unknown>; pollSeconds: number; executor: string; model: string | null }

export function mcpSignalsPlugin(): PluginDefinition<'job-source', McpSignalsOptions> {
  return {
    id: MCP_SIGNALS,
    role: 'job-source',
    describe: 'The items a tool of an MCP server of the registry answers, kept as Signals; each a request card a person approves',
    options: (z) => z.object({
      enabled: z.boolean().default(true),
      server: z.string().regex(MCP_SERVER_NAME, 'a server name of the MCP registry'),
      tool: z.string().min(1).max(128),
      arguments: z.record(z.string(), z.unknown()).default({}),
      // Each sync is one call to the server: at most one a minute.
      pollSeconds: z.number().int().min(60).max(86400).default(300),
      executor: z.string().min(1).default('herdr-claude'),
      model: z.string().min(1).nullable().default(null),
    }).strict(),
    detect: async () => ({ status: 'available', detail: 'calls a tool of a Streamable HTTP server of the MCP registry at each sync' }),
    create(ctx, o) {
      if (!o.enabled || !ctx.signals || !ctx.keepSignal || !ctx.mcpTools) return { disabled: { kind: MCP_SIGNALS, detail: {} } };
      const intake = ctx.intake(ctx.instanceName), keep = ctx.keepSignal;
      const source = createMcpSignalSource({
        name: ctx.instanceName, server: o.server, tool: o.tool, arguments: o.arguments, caller: ctx.mcpTools, keep: (...a) => keep(...a),
        executor: o.executor, ...(o.model ? { model: o.model } : {}), signals: ctx.signals, trust: ctx.intakeTrust,
        ...(intake ? { intake } : {}), knownKeys: ctx.knownKeys,
        ...(ctx.signalRules ? { rules: ctx.signalRules } : {}),
      });
      return { source, pollMs: o.pollSeconds * 1000 };
    },
  };
}

export default mcpSignalsPlugin();
