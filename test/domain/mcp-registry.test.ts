// Issue #3176 part 7: the MCP registry — the servers the hopper defines, and which of them each scope allows. The most
// specific scope that names a list wins; no list anywhere is no server. With the control off, a job gets nothing of it.
import { describe, expect, it } from 'vitest';
import { MCP_ATTACH_FILE, MCP_ATTACH_PLUGIN_FILE, MCP_ATTACH_SERVERS_VARIABLE, MCP_ATTACH_VARIABLE, MCP_CONFIG_FILE, MCP_CONFIG_VARIABLE, MCP_FAIL_JOB_VARIABLE, MCP_LEFT_OUT_VARIABLE, MCP_SERVERS_VARIABLE, NO_MCP_REGISTRY, allowedMcpServers, attachedMcpServers, jobMcpConfig, mcpConfigOf, mcpRegistryCounts, normalMcpRegistry, unknownMcpServers, type McpRegistrySettings } from '../../src/domain/mcp-registry.ts';

const registry: McpRegistrySettings = {
  servers: { docs: { type: 'http', url: 'https://mcp.example/docs' }, fs: { type: 'stdio', command: 'mcp-fs', args: ['--read-only'] }, tickets: { type: 'sse', url: 'https://mcp.example/sse' } },
  all: ['docs'], orgs: { octo: ['docs', 'tickets'] }, repos: { 'octo/tools': ['fs'] }, machines: { box: [] },
};
const OFF = { mcpRegistry: false, toolPinning: false }, REGISTRY = { mcpRegistry: true, toolPinning: false };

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
    expect(jobMcpConfig(OFF, registry, { repo: 'octo/tools' })).toEqual({ files: {}, paths: {}, pinning: false });
  });

  it('is the allowed servers\' definitions while it is on, in Claude Code\'s form', () => {
    const c = jobMcpConfig(REGISTRY, registry, { repo: 'octo/tools' });
    expect(c.paths).toEqual({ [MCP_CONFIG_VARIABLE]: MCP_CONFIG_FILE });
    expect(JSON.parse(c.files[MCP_CONFIG_FILE]!)).toEqual({ mcpServers: { fs: { type: 'stdio', command: 'mcp-fs', args: ['--read-only'] } } });
  });

  it('is an empty config while it is on and no server is allowed: the agent gets no MCP server', () => {
    expect(JSON.parse(jobMcpConfig(REGISTRY, NO_MCP_REGISTRY, {}).files[MCP_CONFIG_FILE]!)).toEqual({ mcpServers: {} });
    expect(mcpConfigOf(registry, [])).toEqual({ mcpServers: {} });
  });
});

// Part 8: MCP tool pinning. Each local server runs behind the pin gateway with its pins; part 13: a Streamable HTTP server
// too, the gateway reaching it at its URL; part 16: a legacy SSE server too, with --sse.
describe('a job\'s MCP config with tool pinning on', () => {
  const PIN = 'a'.repeat(64);
  const pinned: McpRegistrySettings = {
    ...registry, servers: { ...registry.servers, fs: { type: 'stdio', command: 'mcp-fs', args: ['--read-only'], pins: { read: PIN } }, docs: { type: 'http', url: 'https://mcp.example/docs', pins: { search: PIN } }, tickets: { type: 'sse', url: 'https://mcp.example/sse', pins: { list: PIN } } },
    orgs: { octo: ['docs', 'fs', 'tickets'] },
  };

  it('puts each allowed local, Streamable HTTP and SSE server behind the gateway with its pins', () => {
    const c = jobMcpConfig({ mcpRegistry: true, toolPinning: true }, pinned, { repo: 'octo/site' });
    expect(c.pinning).toBe(true);
    const fs = JSON.parse(c.files[MCP_CONFIG_FILE]!).mcpServers;
    expect(Object.keys(fs)).toEqual(['docs', 'fs', 'tickets']);
    expect(fs.fs.command).toBe('sh');
    expect(fs.fs.args.slice(2)).toEqual(['hopper-mcp-pin', 'fs', JSON.stringify({ read: PIN }), 'mcp-fs', '--read-only']);
    expect(fs.fs.args[1]).toContain('$HOPPER_MCP_CONFIG');
    expect(fs.docs).toEqual({ type: 'stdio', command: 'sh', args: [fs.fs.args[0], fs.fs.args[1], 'hopper-mcp-pin', 'docs', JSON.stringify({ search: PIN }), '--url', 'https://mcp.example/docs'] });
    expect(fs.tickets.args.slice(2)).toEqual(['hopper-mcp-pin', 'tickets', JSON.stringify({ list: PIN }), '--sse', 'https://mcp.example/sse']);
  });

  it('gives a local server with no pins an empty pin list: the gateway refuses each of its tools', () => {
    const c = jobMcpConfig({ mcpRegistry: true, toolPinning: true }, registry, { repo: 'octo/tools' });
    expect(JSON.parse(c.files[MCP_CONFIG_FILE]!).mcpServers.fs.args[4]).toBe('{}');
  });

  it('gives no server while the registry is off: no definition is the hopper\'s to pin', () => {
    const c = jobMcpConfig({ mcpRegistry: false, toolPinning: true }, pinned, { repo: 'octo/site' });
    expect(c.paths).toEqual({ [MCP_CONFIG_VARIABLE]: MCP_CONFIG_FILE });
    expect(JSON.parse(c.files[MCP_CONFIG_FILE]!)).toEqual({ mcpServers: {} });
  });

  it('never gives the agent the pins in a server\'s own definition while pinning is off', () => {
    const servers = JSON.parse(jobMcpConfig(REGISTRY, pinned, { repo: 'octo/site' }).files[MCP_CONFIG_FILE]!).mcpServers;
    expect(servers.fs).toEqual({ type: 'stdio', command: 'mcp-fs', args: ['--read-only'] });
    expect(servers.docs).toEqual({ type: 'http', url: 'https://mcp.example/docs' });
    expect(servers.tickets).toEqual({ type: 'sse', url: 'https://mcp.example/sse' });
  });
});

// Issue #3456: a server with `attach` is given to a job whose scope allows it, with the control off, beside the agent's own.
describe('a server attached to jobs', () => {
  const RELAY = { url: 'http://hopper.test/', token: 'hpt_token' };
  const attached: McpRegistrySettings = {
    servers: {
      ...registry.servers, fs: { type: 'stdio', command: 'mcp-fs', args: ['--read-only'], attach: true, pins: { read: 'a'.repeat(64) } },
      far: { type: 'http', url: 'https://mcp.example/far', headers: ['authorization'], attach: true },
    },
    all: ['docs'], orgs: { octo: ['docs', 'far', 'fs'] }, repos: { 'octo/bare': ['docs'] }, machines: {},
  };

  it('is one the job\'s most specific scope allows', () => {
    expect(attachedMcpServers(attached, { repo: 'octo/tools' })).toEqual(['far', 'fs']);
    expect(attachedMcpServers(attached, { repo: 'octo/bare' })).toEqual([]);
    expect(attachedMcpServers(attached, {})).toEqual([]);
  });

  it('is given while both controls are off, with no strict config, and its definition names no token and no secret', () => {
    const c = jobMcpConfig(OFF, attached, { repo: 'octo/tools' }, RELAY);
    expect(c.paths).toEqual({ [MCP_ATTACH_VARIABLE]: MCP_ATTACH_FILE });
    expect(c.pinning).toBe(false);
    expect(JSON.parse(c.files[MCP_ATTACH_FILE]!)).toEqual({ mcpServers: {
      far: { type: 'http', url: 'http://hopper.test/job/mcp/far', headers: { 'x-hopper-job-token': 'hpt_token' } },
      fs: { type: 'stdio', command: 'mcp-fs', args: ['--read-only'] },
    } });
    expect(JSON.parse(c.files[MCP_ATTACH_PLUGIN_FILE]!).name).toBe('hopper-tools');
    expect(JSON.parse(c.vars![MCP_ATTACH_SERVERS_VARIABLE]!)).toEqual([
      { name: 'far', type: 'http', url: 'http://hopper.test/job/mcp/far', relay: true },
      { name: 'fs', type: 'stdio', command: 'mcp-fs', args: ['--read-only'] },
    ]);
  });

  it('is not given out of its scope', () => {
    expect(jobMcpConfig(OFF, attached, { repo: 'octo/bare' }, RELAY)).toEqual({ files: {}, paths: {}, pinning: false });
  });

  it('changes nothing while the registry control is on: the allowed servers, attached or not', () => {
    const c = jobMcpConfig(REGISTRY, attached, { repo: 'octo/tools' }, RELAY);
    expect(c.paths).toEqual({ [MCP_CONFIG_VARIABLE]: MCP_CONFIG_FILE });
    // Part 5: only the names, for the record on the job.
    expect(c.vars).toEqual({ [MCP_SERVERS_VARIABLE]: '["docs","far","fs"]' });
    expect(Object.keys(JSON.parse(c.files[MCP_CONFIG_FILE]!).mcpServers)).toEqual(['docs', 'far', 'fs']);
  });

  it('runs behind the pin gateway while only tool pinning is on, in the strict config', () => {
    const c = jobMcpConfig({ mcpRegistry: false, toolPinning: true }, attached, { repo: 'octo/tools' }, RELAY);
    const servers = JSON.parse(c.files[MCP_CONFIG_FILE]!).mcpServers;
    expect(c.pinning).toBe(true);
    expect(Object.keys(servers)).toEqual(['far', 'fs']);
    expect(servers.fs.args[2]).toBe('hopper-mcp-pin');
  });

  it('keeps attach only when it is on', () => {
    const kept = normalMcpRegistry({ servers: { a: { type: 'stdio', command: 'a', args: [], attach: false }, b: { type: 'http', url: 'https://b.example', headers: [], attach: true } }, orgs: {}, repos: {}, machines: {} });
    expect(kept.servers).toEqual({ a: { type: 'stdio', command: 'a', args: [] }, b: { type: 'http', url: 'https://b.example', attach: true } });
  });
});

describe('an attached server whose last check failed (issue #3456 part 3)', () => {
  const attached: McpRegistrySettings = { servers: { docs: { type: 'http', url: 'https://mcp.example/docs', attach: true }, fs: { type: 'stdio', command: 'mcp-fs', args: [], attach: true } }, all: ['docs', 'fs'], orgs: {}, repos: {}, machines: {} };
  const failing = { servers: { fs: 'box has no command mcp-fs' }, failJob: false }, why = 'its last check failed: box has no command mcp-fs';
  const given = (c: ReturnType<typeof jobMcpConfig>) => Object.keys((JSON.parse(c.files[MCP_ATTACH_FILE] ?? '{"mcpServers":{}}') as { mcpServers: object }).mcpServers);

  it('is left out, with why, and the others are given', () => {
    const c = jobMcpConfig(OFF, attached, {}, undefined, false, failing);
    expect(given(c)).toEqual(['docs']);
    expect(JSON.parse(c.vars![MCP_LEFT_OUT_VARIABLE]!)).toEqual([{ server: 'fs', why }]);
    expect(c.vars![MCP_FAIL_JOB_VARIABLE]).toBeUndefined();
  });

  it('fails the job when the setting says so, and only when the job would get it', () => {
    expect(jobMcpConfig(OFF, attached, {}, undefined, false, { ...failing, failJob: true }).vars![MCP_FAIL_JOB_VARIABLE]).toBe(`the shared MCP server fs is not usable: ${why}`);
    expect(jobMcpConfig(OFF, { ...attached, all: ['docs'] }, {}, undefined, false, { ...failing, failJob: true })).toEqual(jobMcpConfig(OFF, { ...attached, all: ['docs'] }, {}));
  });

  it('changes nothing while the registry control is on', () => {
    expect(jobMcpConfig(REGISTRY, attached, {}, undefined, false, { ...failing, failJob: true })).toEqual(jobMcpConfig(REGISTRY, attached, {}));
  });
});
