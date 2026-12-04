// MCP-backed signal sources (issue #3164 part 12, design.md "Signals: MCP-backed sources"). An `mcp-signals` job source
// names a Streamable HTTP server of the user's MCP registry and one of its tools. At each sync the hopper calls that tool
// and keeps each item of its answer as a pending Signal, once per its id, as a signed webhook keeps a delivery: the same
// request card, Signal rules and job (`signal-webhook.ts`, by the kind `mcp-signals`). Pure: what an answer comes to, and
// a tool's hash, which a server's pins are checked against.
import { createHash } from 'node:crypto';
import { signalDelivery, type SignalDelivery } from './signal-webhook.ts';

export { MCP_SIGNALS } from './signal-webhook.ts';

/** At most this many items of one answer are kept: the rest are cut, and counted. */
export const MCP_SIGNALS_MAX = 50;

/** A tool's answer as MCP gives it (`tools/call`): content blocks, optional structured content, and whether it is an error. */
export interface McpToolAnswer {
  content?: unknown[];
  structuredContent?: unknown;
  isError?: boolean;
}

/** One tool call to a server of the user's MCP registry (`src/users/mcp-tool-call.ts`): its answer, or an Error that says why none. */
export interface McpToolCaller {
  call(server: string, tool: string, args: Record<string, unknown>): Promise<McpToolAnswer>;
}

/** What an answer comes to: the deliveries to keep, the items refused and why, the items cut; or an error. */
export type McpSignalsRead = { deliveries: SignalDelivery[]; refused: string[]; cut: number } | { error: string };

const obj = (v: unknown): Record<string, unknown> | undefined => (v !== null && typeof v === 'object' && !Array.isArray(v) ? v as Record<string, unknown> : undefined);
const texts = (a: McpToolAnswer): string[] => (a.content ?? []).flatMap((c) => { const o = obj(c); return o?.type === 'text' && typeof o.text === 'string' ? [o.text] : []; });

/** The list an answer holds: `structuredContent.signals`, else a text block that is a JSON array or an object with `signals`. */
function listOf(a: McpToolAnswer): unknown[] | undefined {
  const structured = obj(a.structuredContent)?.signals;
  if (Array.isArray(structured)) return structured;
  for (const text of texts(a)) {
    let json: unknown;
    try { json = JSON.parse(text); } catch { continue; }
    if (Array.isArray(json)) return json;
    const inner = obj(json)?.signals;
    if (Array.isArray(inner)) return inner;
  }
  return undefined;
}

/** The deliveries of a tool's answer: each item as the hopper's own delivery (`signalDelivery`), at most `MCP_SIGNALS_MAX`. */
export function mcpSignalsOfAnswer(a: McpToolAnswer): McpSignalsRead {
  if (a.isError === true) return { error: `the tool answered an error: ${texts(a).join(' ').slice(0, 500) || 'no text'}` };
  const list = listOf(a);
  if (!list) return { error: 'the tool answered no list of Signals: structuredContent.signals, or a text that is a JSON array or an object with signals' };
  const deliveries: SignalDelivery[] = [], refused: string[] = [];
  list.slice(0, MCP_SIGNALS_MAX).forEach((item, i) => {
    const parsed = signalDelivery.safeParse(item);
    if (parsed.success) deliveries.push(parsed.data);
    else refused.push(`item ${i + 1}: ${parsed.error.issues.map((x) => `${x.path.join('.') || 'item'}: ${x.message}`).join('; ')}`);
  });
  return { deliveries, refused, cut: Math.max(0, list.length - MCP_SIGNALS_MAX) };
}

const sorted = (v: unknown): unknown => Array.isArray(v) ? v.map(sorted)
  : v !== null && typeof v === 'object' ? Object.fromEntries(Object.keys(v).sort().map((k) => [k, sorted((v as Record<string, unknown>)[k])])) : v;

/** A tool's hash, as the pin gateway makes it (issue #3176 part 8): SHA-256 in hex of its definition as JSON, keys sorted. */
export const mcpToolHash = (tool: unknown): string => createHash('sha256').update(JSON.stringify(sorted(tool))).digest('hex');
