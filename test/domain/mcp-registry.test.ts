// Issue #3176 part 7: the MCP registry — the servers the hopper defines, and which of them each scope allows. The most
// specific scope that names a list wins; no list anywhere is no server. With the control off, a job gets nothing of it.
import { describe, expect, it } from 'vitest';
import { MCP_CONFIG_FILE, MCP_CONFIG_VARIABLE, NO_MCP_REGISTRY, allowedMcpServers, jobMcpConfig, mcpConfigOf, mcpRegistryCounts, normalMcpRegistry, unknownMcpServers, type McpRegistrySettings } from '../../src/domain/mcp-registry.ts';

const registry: McpRegistrySettings = {
  servers: { docs: { type: 'http', url: 'https://mcp.example/docs' }, fs: { type: 'stdio', command: 'mcp-fs', args: ['--read-only'] }, tickets: { type: 'sse', url: 'https://mcp.example/sse' } },
  all: ['docs'], orgs: { octo: ['docs', 'tickets'] }, repos: { 'octo/tools': ['fs'] }, machines: { box: [] },
};

describe('allowedMcpServers', () => {
  it('allows no server when no scope names a list', () => {
    expect(allowedMcpServers(NO_MCP_REGISTRY, { repo: 'octo/tools', machine: 'box' })).toEqual({ servers: [], from: 'unset' });
  });

  it('takes the list of the most specific scope: machine, repository, org, then all', () => {
    expect(allowedMcpServers(registry, {})).toEqual({ servers: ['docs'], from: 'all' });
    expect(allowedMcpServers(registry, { repo: 'Octo/Site' })).toEqual({ servers: ['docs', 'tickets'], from: 'org' });
    expect(allowedMcpServers(registry, { repo: 'octo/tools' })).toEqual({ servers: ['fs'], from: 'repo' });
    expect(allowedMcpServers(registry, { repo: 'octo/tools', machine: 'box' })).toEqual({ servers: [], from: 'machine' });
  });

  it('never allows a name the registry does not define', () => {
    expect(allowedMcpServers({ ...registry, all: ['docs', 'gone'] }, {}).servers).toEqual(['docs']);
  });
});

describe('the registry as kept', () => {
  it('keeps orgs and repositories in lowercase and each list sorted, once each', () => {
    const kept = normalMcpRegistry({ servers: registry.servers, all: ['tickets', 'docs', 'docs'], orgs: { Octo: ['docs'] }, repos: { 'Octo/Tools': ['fs'] }, machines: { Box: ['fs'] } });
    expect(kept).toEqual({ servers: registry.servers, all: ['docs', 'tickets'], orgs: { octo: ['docs'] }, repos: { 'octo/tools': ['fs'] }, machines: { Box: ['fs'] } });
    expect(normalMcpRegistry(NO_MCP_REGISTRY)).toEqual(NO_MCP_REGISTRY);
  });

  it('names a server a list uses but the registry does not define', () => {
    expect(unknownMcpServers(registry)).toEqual([]);
    expect(unknownMcpServers({ ...registry, repos: { 'a/b': ['nope', 'fs'] } })).toEqual(['nope']);
  });

  it('counts servers and scopes, never names them', () => {
    expect(mcpRegistryCounts(registry)).toEqual({ servers: 3, all: true, orgs: 1, repos: 1, machines: 1 });
  });
});

describe('a job\'s MCP config', () => {
  it('is nothing while the control is off', () => {
    expect(jobMcpConfig(false, registry, { repo: 'octo/tools' })).toEqual({ files: {}, paths: {} });
  });

  it('is the allowed servers\' definitions while it is on, in Claude Code\'s form', () => {
    const c = jobMcpConfig(true, registry, { repo: 'octo/tools' });
    expect(c.paths).toEqual({ [MCP_CONFIG_VARIABLE]: MCP_CONFIG_FILE });
    expect(JSON.parse(c.files[MCP_CONFIG_FILE]!)).toEqual({ mcpServers: { fs: { type: 'stdio', command: 'mcp-fs', args: ['--read-only'] } } });
  });

  it('is an empty config while it is on and no server is allowed: the agent gets no MCP server', () => {
    expect(JSON.parse(jobMcpConfig(true, NO_MCP_REGISTRY, {}).files[MCP_CONFIG_FILE]!)).toEqual({ mcpServers: {} });
    expect(mcpConfigOf(registry, [])).toEqual({ mcpServers: {} });
  });
});
