// The security controls (issue #3176, design.md "Security controls"), apart from settings.ts for its size: a user's
// key-value setting, every control off when never set. The MCP registry (part 7) too: no server when never set; and its servers' health settings and index refreshes (issue #3456).
import type { IndexRefresh } from '../domain/index-refresh.ts';
import type { McpHealthSettings } from '../domain/mcp-health.ts';
import { NO_MCP_REGISTRY, type McpRegistrySettings } from '../domain/mcp-registry.ts';
import { NO_SECURITY_CONTROLS, type SecurityControlsSettings } from '../domain/security-controls.ts';

export function securityControlsSettings(read: (key: string) => string | undefined, write: (key: string, value: string) => void): {
  getSecurityControls(): SecurityControlsSettings;
  setSecurityControls(controls: SecurityControlsSettings): void;
  getMcpRegistry(): McpRegistrySettings;
  setMcpRegistry(registry: McpRegistrySettings): void;
  getMcpHealth(): Partial<McpHealthSettings> | undefined;
  setMcpHealth(settings: McpHealthSettings): void;
  getIndexRefreshes(): IndexRefresh[];
  setIndexRefreshes(refreshes: readonly IndexRefresh[]): void;
} {
  return {
    getSecurityControls() {
      const text = read('securityControls');
      return text === undefined ? NO_SECURITY_CONTROLS : { ...NO_SECURITY_CONTROLS, ...(JSON.parse(text) as Partial<SecurityControlsSettings>) };
    },
    setSecurityControls: ({ all, orgs, repos, machines }) => write('securityControls', JSON.stringify({ all, orgs, repos, machines })),
    getMcpRegistry() {
      const text = read('mcpRegistry');
      return text === undefined ? NO_MCP_REGISTRY : { ...NO_MCP_REGISTRY, ...(JSON.parse(text) as Partial<McpRegistrySettings>) };
    },
    setMcpRegistry: ({ servers, all, orgs, repos, machines }) => write('mcpRegistry', JSON.stringify({ servers, ...(all ? { all } : {}), orgs, repos, machines })),
    getMcpHealth() {
      const text = read('mcpHealth');
      return text === undefined ? undefined : JSON.parse(text) as Partial<McpHealthSettings>;
    },
    setMcpHealth: ({ everyMinutes, onFailing }) => write('mcpHealth', JSON.stringify({ everyMinutes, onFailing })),
    getIndexRefreshes: () => JSON.parse(read('indexRefreshes') ?? '[]') as IndexRefresh[],
    setIndexRefreshes: (refreshes) => write('indexRefreshes', JSON.stringify(refreshes)),
  };
}
