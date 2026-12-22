// Issue #3176 part 7: the hopper places a job's MCP config — the registry's allowed servers — beside its proxy token, and
// names it in HOPPER_MCP_CONFIG, only while the `mcpRegistry` security control is on for the job's repository or machine.
// Off (the default): no file and no variable, and the job's agent starts as it did before.
import { describe, expect, it } from 'vitest';
import { createUserGitHubProxy } from '../../src/users/github-proxy.ts';
import type { Job, MachineSnapshot } from '../../src/domain/types.ts';
import { mintLinkKey } from '../../src/client/link.ts';
import { NO_SECURITY_CONTROLS, type SecurityControlsSettings } from '../../src/domain/security-controls.ts';
import { NO_MCP_REGISTRY, type McpRegistrySettings } from '../../src/domain/mcp-registry.ts';

function proxyWith(controls: SecurityControlsSettings, registry: McpRegistrySettings) {
  const store = {
    events: { recent: () => [], append: () => undefined }, skillLibrary: { getWorkSkills: () => undefined, versions: () => [] },
    settings: { getJobEgress: () => ({ route: false }), getUsageEvents: () => undefined, getUsageAlerts: () => undefined, getSecurityControls: () => controls, getMcpRegistry: () => registry },
  };
  return createUserGitHubProxy({
    user: { id: 'u1', name: 'u1' } as never, store: store as never, linkPrivateKey: mintLinkKey().privateKey, accounts: { endpoints: () => ({ url: 'https://github.com', apiUrl: 'https://api.github.com' }) } as never,
    url: () => 'http://hopper:4790', artifactUrl: (id) => id, publicUrl: () => undefined, sources: () => [], clock: { now: () => new Date() }, logger: { warn: () => undefined },
  });
}
const job = { id: 'j1', spec: {}, source: { kind: 'github', key: 'octo/tools#1', repo: 'octo/tools' } } as unknown as Job;
const machine: MachineSnapshot = { id: 'box', label: 'box', maxLanes: 1, online: true, executors: ['herdr-claude'] };
const registry: McpRegistrySettings = { servers: { docs: { type: 'http', url: 'https://mcp.example/docs' }, fs: { type: 'stdio', command: 'mcp-fs', args: [] } }, all: ['docs'], orgs: {}, repos: { 'octo/tools': ['fs'] }, machines: {} };

describe('a job\'s MCP config (issue #3176 part 7)', () => {
  it('is not placed while the control is off, the default', () => {
    const p = proxyWith(NO_SECURITY_CONTROLS, registry).jobProxy(job, machine)!;
    expect(p.paths.HOPPER_MCP_CONFIG).toBeUndefined();
    expect(p.files['hopper/mcp.json']).toBeUndefined();
  });

  it('is the repository\'s allowed servers while the control is on for its org', () => {
    const p = proxyWith({ ...NO_SECURITY_CONTROLS, orgs: { octo: { mcpRegistry: true } } }, registry).jobProxy(job, machine)!;
    expect(p.paths.HOPPER_MCP_CONFIG).toBe('hopper/mcp.json');
    expect(JSON.parse(p.files['hopper/mcp.json']!)).toEqual({ mcpServers: { fs: { type: 'stdio', command: 'mcp-fs', args: [] } } });
  });

  it('is empty while the control is on for the machine and the registry allows nothing', () => {
    const p = proxyWith({ ...NO_SECURITY_CONTROLS, machines: { box: { mcpRegistry: true } } }, NO_MCP_REGISTRY).jobProxy(job, machine)!;
    expect(JSON.parse(p.files['hopper/mcp.json']!)).toEqual({ mcpServers: {} });
  });

  it('is not placed when a narrower scope turns the control off', () => {
    const p = proxyWith({ ...NO_SECURITY_CONTROLS, all: { mcpRegistry: true }, repos: { 'octo/tools': { mcpRegistry: false } } }, registry).jobProxy(job, machine)!;
    expect(p.paths.HOPPER_MCP_CONFIG).toBeUndefined();
  });

  it('places the pin gateway beside the config while tool pinning is on (part 8), and not while it is off', () => {
    const on = proxyWith({ ...NO_SECURITY_CONTROLS, all: { mcpRegistry: true, toolPinning: true } }, registry).jobProxy(job, machine)!;
    expect(on.files['hopper/mcp-pin.mjs']).toContain('hopper-mcp-pin');
    expect(Object.keys(JSON.parse(on.files['hopper/mcp.json']!).mcpServers)).toEqual(['fs']);
    const off = proxyWith({ ...NO_SECURITY_CONTROLS, all: { mcpRegistry: true } }, registry).jobProxy(job, machine)!;
    expect(off.files['hopper/mcp-pin.mjs']).toBeUndefined();
  });

  it('is the attached servers, not strict, while the control is off (issue #3456); nothing out of their scope', () => {
    const attached: McpRegistrySettings = { ...registry, servers: { ...registry.servers, fs: { type: 'stdio', command: 'mcp-fs', args: [], attach: true } } };
    const p = proxyWith(NO_SECURITY_CONTROLS, attached).jobProxy(job, machine)!;
    expect(p.paths.HOPPER_MCP_CONFIG).toBeUndefined();
    expect(p.paths.HOPPER_MCP_ATTACH).toBe('hopper/mcp-attach/.mcp.json');
    expect(Object.keys(JSON.parse(p.files['hopper/mcp-attach/.mcp.json']!).mcpServers)).toEqual(['fs']);
    expect(JSON.parse(p.vars.HOPPER_MCP_ATTACH_SERVERS!)).toEqual([{ name: 'fs', type: 'stdio', command: 'mcp-fs', args: [] }]);
    const other = proxyWith(NO_SECURITY_CONTROLS, attached).jobProxy({ ...job, source: { ...job.source, repo: 'octo/site' } } as Job, machine)!;
    expect(other.paths.HOPPER_MCP_ATTACH).toBeUndefined();
    expect(other.vars.HOPPER_MCP_ATTACH_SERVERS).toBeUndefined();
  });

  it('places the launcher of a server with a vault secret on a box of a template only; elsewhere the server is left out (issue #3456)', () => {
    const graph: McpRegistrySettings = { ...registry, servers: { fs: { type: 'stdio', command: 'graph', args: [], env: { KEY: { secret: 'GRAPH_KEY' } }, attach: true } }, all: [] };
    const box = { ...machine, template: 'graph', client: { vault: '/client/hopper-secret' } } as unknown as MachineSnapshot;
    const on = proxyWith(NO_SECURITY_CONTROLS, graph).jobProxy(job, box)!;
    expect(on.paths.HOPPER_MCP_ENV).toBe('hopper/mcp-env.mjs');
    expect(on.files['hopper/mcp-env.mjs']).toContain('hopper-mcp-env');
    expect(JSON.parse(on.files['hopper/mcp-env.json']!)).toEqual({ fs: { KEY: { secret: 'GRAPH_KEY' } } });
    const off = proxyWith(NO_SECURITY_CONTROLS, graph).jobProxy(job, machine)!;
    expect(off.paths.HOPPER_MCP_ENV).toBeUndefined();
    expect(off.paths.HOPPER_MCP_ATTACH).toBeUndefined();
    expect(off.vars.HOPPER_MCP_LEFT_OUT).toContain('"server":"fs"');
  });
});
