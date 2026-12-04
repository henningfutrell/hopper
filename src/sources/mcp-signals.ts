// An MCP-backed signal source (issue #3164 part 12, design.md "Signals: MCP-backed sources"): at each sync it calls one
// tool of a Streamable HTTP server of the user's MCP registry, with the arguments its config names, and keeps each item of
// the answer as a pending Signal, once per its id (`keepSignal`). Then it is a signed webhook's source by its own kind
// (`signed-webhook.ts`): a pending Signal is a request card, a Signal rule may approve it, a person's Approve makes one job
// of the approved text. A call that fails, or an answer with no list, fails the sync: Sources shows why, and the Signals
// kept before stay. An item that is no delivery is refused, and the source says which and why.
import { mcpSignalsOfAnswer, MCP_SIGNALS, type McpToolCaller } from '../domain/signal-mcp.ts';
import type { SignalDelivery } from '../domain/signal-webhook.ts';
import type { IntakeSignal } from '../domain/signals.ts';
import type { JobSource } from '../domain/ports.ts';
import { createSignedWebhookSource, type SignedWebhookSourceOptions } from './signed-webhook.ts';

export interface McpSignalSourceOptions extends Omit<SignedWebhookSourceOptions, 'kind' | 'format'> {
  server: string;
  tool: string;
  arguments: Record<string, unknown>;
  caller: McpToolCaller;
  keep(source: string, kind: string, delivery: SignalDelivery): { signal: IntakeSignal; replayed: boolean };
}

export function createMcpSignalSource(o: McpSignalSourceOptions): JobSource {
  const inner = createSignedWebhookSource({ ...o, kind: MCP_SIGNALS });
  let last: { refused: string[]; cut: number; kept: number } = { refused: [], cut: 0, kept: 0 };
  return {
    ...inner,
    describe: () => ({ server: o.server, tool: o.tool, refused: last.refused, cut: last.cut, kept: last.kept }),
    async discover() {
      const read = mcpSignalsOfAnswer(await o.caller.call(o.server, o.tool, o.arguments));
      if ('error' in read) throw new Error(`tool ${o.tool} of server ${o.server}: ${read.error}`);
      const kept = read.deliveries.filter((d) => !o.keep(o.name, MCP_SIGNALS, d).replayed).length;
      last = { refused: read.refused, cut: read.cut, kept };
      return inner.discover();
    },
  };
}
