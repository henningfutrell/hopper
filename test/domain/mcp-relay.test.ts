// Issue #3176 part 15: a Streamable HTTP server of the MCP registry that needs secrets (headers). The registry names only
// the headers; their values are system secrets the hopper keeps. A job never holds them: its agent reaches the server
// through the hopper's relay (`/job/mcp/<server>`), with the job's proxy token, and the hopper adds the headers.
import { describe, expect, it } from 'vitest';
import { MCP_CONFIG_FILE, MCP_RELAY_TOKEN_HEADER, jobMcpConfig, mayUseMcpServer, mcpHeaderProblem, mcpHeaderSecret, mcpRelayUrl, normalMcpRegistry, type McpRegistrySettings } from '../../src/domain/mcp-registry.ts';

const registry: McpRegistrySettings = {
  servers: { docs: { type: 'http', url: 'https://mcp.example/docs' }, tickets: { type: 'http', url: 'https://mcp.example/tickets', headers: ['authorization', 'x-tenant'], pins: { list: 'a'.repeat(64) } } },
  all: ['docs', 'tickets'], orgs: {}, repos: { 'octo/site': ['docs'] }, machines: { box: ['tickets'] },
};
const RELAY = { url: 'http://hopper:4790/', token: 'job-token' };
const serversOf = (c: { files: Record<string, string> }) => JSON.parse(c.files[MCP_CONFIG_FILE]!).mcpServers as Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

describe('a registry server with secrets', () => {
  it('is given to the agent as the hopper\'s relay, with the job\'s token and never a secret', () => {
    const servers = serversOf(jobMcpConfig({ mcpRegistry: true, toolPinning: false }, registry, { repo: 'octo/tools' }, RELAY));
    expect(servers.docs).toEqual({ type: 'http', url: 'https://mcp.example/docs' });
    expect(servers.tickets).toEqual({ type: 'http', url: 'http://hopper:4790/job/mcp/tickets', headers: { [MCP_RELAY_TOKEN_HEADER]: 'job-token' } });
  });

  it('is left out when the job has no relay: the hopper cannot add its headers', () => {
    expect(Object.keys(serversOf(jobMcpConfig({ mcpRegistry: true, toolPinning: false }, registry, { repo: 'octo/tools' })))).toEqual(['docs']);
  });

  it('runs behind the pin gateway with the relay\'s URL while pinning is on, the token read from the job\'s token file', () => {
    const servers = serversOf(jobMcpConfig({ mcpRegistry: true, toolPinning: true }, registry, { repo: 'octo/tools' }, RELAY));
    expect(servers.tickets.args.slice(2)).toEqual(['hopper-mcp-pin', 'tickets', JSON.stringify({ list: 'a'.repeat(64) }), '--relay', 'http://hopper:4790/job/mcp/tickets']);
    expect(JSON.stringify(servers)).not.toContain('job-token');
    expect(servers.docs.args.slice(-2)).toEqual(['--url', 'https://mcp.example/docs']);
  });

  it('keeps its header names in lowercase, sorted, once each', () => {
    const kept = normalMcpRegistry({ ...registry, servers: { t: { type: 'http', url: 'https://x.example', headers: ['X-Tenant', 'Authorization', 'x-tenant'] } } });
    expect(kept.servers.t).toEqual({ type: 'http', url: 'https://x.example', headers: ['authorization', 'x-tenant'] });
  });

  it('refuses a header the relay sets itself, or one that is not a plain name', () => {
    expect(mcpHeaderProblem(['Authorization', 'x-api-key'])).toBeUndefined();
    for (const h of ['host', 'Content-Type', 'mcp-session-id', 'Mcp-Protocol-Version', 'accept', MCP_RELAY_TOKEN_HEADER, 'connection', 'cookie', 'a.b', 'a b', ''])
      expect(mcpHeaderProblem([h]), h).toBeDefined();
  });

  it('names each header\'s secret by its server and its name in lowercase', () => {
    expect(mcpHeaderSecret('tickets', 'Authorization')).toBe('mcp-header.tickets.authorization');
  });

  it('gives the relay\'s URL at the hopper\'s URL, with or without its slash', () => {
    expect(mcpRelayUrl('http://hopper:4790', 'tickets')).toBe('http://hopper:4790/job/mcp/tickets');
    expect(mcpRelayUrl('http://hopper:4790/', 'tickets')).toBe('http://hopper:4790/job/mcp/tickets');
  });
});

describe('who may use a server through the relay', () => {
  it('is the work its scope allows: the machine\'s list, else the repository\'s, its org\'s or all', () => {
    expect(mayUseMcpServer(registry, 'tickets', { repo: 'octo/tools', machine: 'box' })).toBe(true);
    expect(mayUseMcpServer(registry, 'tickets', { repo: 'octo/site', machine: 'other' })).toBe(false);
    expect(mayUseMcpServer(registry, 'docs', { repo: 'octo/site' })).toBe(true);
    expect(mayUseMcpServer(registry, 'nope', { repo: 'octo/tools' })).toBe(false);
  });

  it('with no machine known, is the repository\'s list or any machine\'s', () => {
    expect(mayUseMcpServer(registry, 'tickets', { repo: 'octo/site' })).toBe(true);
    expect(mayUseMcpServer({ ...registry, machines: {} }, 'tickets', { repo: 'octo/site' })).toBe(false);
  });
});
