// The MCP registry's server secrets (issue #3176 part 15, design.md "MCP server secrets"): the value of each header a
// Streamable HTTP server of the registry names, a system secret of the user's vault (`mcp-header.<server>.<header>`).
// An admin sets or removes one (`POST /ui/api/mcp-registry/secrets`); the hopper opens it only in its own process, at the
// relay (`/job/mcp/<server>`, src/http/job-mcp.ts), to add it to a job's call, and for an MCP-backed signal source's own call
// (issue #3164 part 12, src/users/mcp-tool-call.ts): never a job, a machine or a box.
import { mcpHeaderSecret, type McpRegistrySettings } from '../domain/mcp-registry.ts';
import type { SystemSecretName } from '../domain/vault.ts';
import type { SystemSecrets } from '../vault/system.ts';

/** One header's secret as a person sees it: set, who set it, when and its last 4 characters. Never its value. */
export interface McpSecretView { set: boolean; setBy?: string; setAt?: string; last4?: string }

export type McpSecretChange = { action: 'set'; value: string } | { action: 'remove' };

export interface McpSecrets {
  /** Each Streamable HTTP server's headers and their secrets' metadata; `problem`, why none can be kept now. */
  view(registry: McpRegistrySettings): { secrets: Record<string, Record<string, McpSecretView>>; problem?: string };
  /** Sets or removes one header's secret. 404: the registry has no such server, or it names no such header. */
  change(registry: McpRegistrySettings, server: string, header: string, change: McpSecretChange, by: string): { ok: true } | { refused: 400 | 404 | 503; error: string };
  /** The headers a call to `server` goes with, opened now; or the header whose secret is not set, or cannot be opened. */
  headers(registry: McpRegistrySettings, server: string): { headers: Record<string, string> } | { missing: string; why: string };
  /** Drops each kept secret whose header the registry no longer names. */
  prune(registry: McpRegistrySettings, by: string): void;
}

const PURPOSE = 'the MCP relay';
const headersOf = (registry: McpRegistrySettings, server: string): string[] => {
  const s = Object.hasOwn(registry.servers, server) ? registry.servers[server] : undefined;
  return s?.type === 'http' ? s.headers ?? [] : [];
};

export function createMcpSecrets(o: { system: Pick<SystemSecrets, 'open' | 'meta' | 'keep' | 'drop' | 'problem' | 'list'> }): McpSecrets {
  return {
    view(registry) {
      const secrets: Record<string, Record<string, McpSecretView>> = {};
      for (const name of Object.keys(registry.servers)) {
        const headers = headersOf(registry, name);
        if (headers.length === 0) continue;
        secrets[name] = Object.fromEntries(headers.map((h) => {
          const meta = o.system.meta(mcpHeaderSecret(name, h));
          return [h, meta ? { set: true, setBy: meta.setBy, setAt: meta.setAt, ...(meta.last4 ? { last4: meta.last4 } : {}) } : { set: false }];
        }));
      }
      const problem = o.system.problem();
      return { secrets, ...(problem ? { problem } : {}) };
    },
    change(registry, server, header, change, by) {
      const h = header.toLowerCase();
      if (!headersOf(registry, server).includes(h)) return { refused: 404, error: `the MCP registry has no Streamable HTTP server ${server} that names the header ${h}` };
      if (change.action === 'remove') { o.system.drop(mcpHeaderSecret(server, h), by); return { ok: true }; }
      const problem = o.system.problem();
      if (problem) return { refused: 503, error: problem };
      const r = o.system.keep(mcpHeaderSecret(server, h), change.value, by);
      return r.ok ? { ok: true } : { refused: r.code === 'unavailable' ? 503 : 400, error: r.error };
    },
    headers(registry, server) {
      const out: Record<string, string> = {};
      for (const h of headersOf(registry, server)) {
        let value: string | undefined;
        try { value = o.system.open(mcpHeaderSecret(server, h), PURPOSE); } catch (e) { return { missing: h, why: e instanceof Error ? e.message : String(e) }; }
        if (value === undefined) return { missing: h, why: 'no secret is set for it' };
        out[h] = value;
      }
      return { headers: out };
    },
    prune(registry, by) {
      const kept = new Set<string>(Object.keys(registry.servers).flatMap((n) => headersOf(registry, n).map((h) => mcpHeaderSecret(n, h))));
      for (const { name } of o.system.list()) if (name.startsWith('mcp-header.') && !kept.has(name)) o.system.drop(name as SystemSecretName, by);
    },
  };
}
