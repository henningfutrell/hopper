// Issue #3456 part 2: a stdio server's variables and files. The agent's config names only the launcher and the command; the
// values, or the names of the vault secrets that hold them, are in a file of the launcher's, and never a secret's value.
import { describe, expect, it } from 'vitest';
import { MCP_ENV_CLIENT_VARIABLE, MCP_ENV_FILE, MCP_ENV_VARIABLES, NO_VAULT_HERE, mcpEnvProblem } from '../../src/domain/mcp-env.ts';
import { MCP_PRESETS } from '../../src/domain/mcp-presets.ts';
import { MCP_ATTACH_FILE, MCP_ATTACH_SERVERS_VARIABLE, MCP_CONFIG_FILE, MCP_LEFT_OUT_VARIABLE, jobMcpConfig, normalMcpRegistry, type McpRegistrySettings } from '../../src/domain/mcp-registry.ts';

const OFF = { mcpRegistry: false, toolPinning: false }, REGISTRY = { mcpRegistry: true, toolPinning: false };
const PLAIN = { BACKEND: { value: 'cloud' } };
const SECRET = { BACKEND: { value: 'cloud' }, CREDENTIALS: { file: 'GRAPH_READER' }, KEY: { secret: 'GRAPH_KEY' } };
const registry: McpRegistrySettings = {
  servers: {
    bare: { type: 'stdio', command: 'mcp-fs', args: [], attach: true },
    graph: { type: 'stdio', command: 'graph', args: ['serve', '--mcp'], env: SECRET, attach: true },
    plain: { type: 'stdio', command: 'plain', args: [], env: PLAIN, attach: true },
  },
  all: ['bare', 'graph', 'plain'], orgs: {}, repos: {}, machines: {},
};
const serversOf = (text: string | undefined) => (JSON.parse(text!) as { mcpServers: Record<string, { command: string; args: string[] }> }).mcpServers;

describe('a job\'s config with a server that has an environment', () => {
  it('starts it behind the launcher, and names no variable, value or secret in the agent\'s config', () => {
    const c = jobMcpConfig(OFF, registry, {}, undefined, true);
    const servers = serversOf(c.files[MCP_ATTACH_FILE]);
    expect(servers.bare).toEqual({ type: 'stdio', command: 'mcp-fs', args: [] });
    expect(servers.graph!.command).toBe('sh');
    expect(servers.graph!.args[1]).toContain(`$${MCP_ENV_CLIENT_VARIABLE}`);
    expect(servers.graph!.args.slice(2)).toEqual(['hopper-mcp-env', 'graph', 'graph', 'serve', '--mcp']);
    expect(c.files[MCP_ATTACH_FILE]).not.toMatch(/cloud|GRAPH_|CREDENTIALS/);
    expect(c.vars![MCP_ATTACH_SERVERS_VARIABLE]).not.toMatch(/cloud|GRAPH_|CREDENTIALS/);
    expect(JSON.parse(c.files[MCP_ENV_FILE]!)).toEqual({ graph: SECRET, plain: PLAIN });
    expect(c.launcher).toBe(true);
    expect(c.vars![MCP_LEFT_OUT_VARIABLE]).toBeUndefined();
    const given = JSON.parse(c.vars![MCP_ATTACH_SERVERS_VARIABLE]!) as { name: string; env?: string[] }[];
    expect(given.map((s) => [s.name, s.env])).toEqual([['bare', undefined], ['graph', [...MCP_ENV_VARIABLES]], ['plain', [...MCP_ENV_VARIABLES]]]);
  });

  it('leaves out, with why, a server that needs a vault secret where the vault gives none; one of plain values stays', () => {
    const c = jobMcpConfig(OFF, registry, {}, undefined, false);
    expect(Object.keys(serversOf(c.files[MCP_ATTACH_FILE]))).toEqual(['bare', 'plain']);
    expect(JSON.parse(c.vars![MCP_LEFT_OUT_VARIABLE]!)).toEqual([{ server: 'graph', why: NO_VAULT_HERE }]);
    expect(JSON.parse(c.files[MCP_ENV_FILE]!)).toEqual({ plain: PLAIN });
  });

  it('says so too when no other server is attached', () => {
    const c = jobMcpConfig(OFF, { ...registry, all: ['graph'] }, {}, undefined, false);
    expect(c.files).toEqual({});
    expect(c.paths).toEqual({});
    expect(JSON.parse(c.vars![MCP_LEFT_OUT_VARIABLE]!)).toEqual([{ server: 'graph', why: NO_VAULT_HERE }]);
  });

  it('runs the launcher in the strict config too, and behind the pin gateway', () => {
    const strict = jobMcpConfig(REGISTRY, registry, {}, undefined, true);
    expect(serversOf(strict.files[MCP_CONFIG_FILE]).graph!.args.slice(2)).toEqual(['hopper-mcp-env', 'graph', 'graph', 'serve', '--mcp']);
    expect(JSON.parse(strict.files[MCP_ENV_FILE]!)).toEqual({ graph: SECRET, plain: PLAIN });
    const pinned = serversOf(jobMcpConfig({ mcpRegistry: true, toolPinning: true }, registry, {}, undefined, true).files[MCP_CONFIG_FILE]).graph!;
    expect(pinned.args.slice(2, 6)).toEqual(['hopper-mcp-pin', 'graph', '{}', 'sh']);
    expect(pinned.args.slice(-5)).toEqual(['hopper-mcp-env', 'graph', 'graph', 'serve', '--mcp']);
  });

  it('places no launcher when no server given has an environment', () => {
    const c = jobMcpConfig(OFF, { ...registry, all: ['bare'] }, {}, undefined, true);
    expect(c.launcher).toBeUndefined();
    expect(c.files[MCP_ENV_FILE]).toBeUndefined();
  });

  it('keeps no empty environment', () => {
    const kept = normalMcpRegistry({ ...registry, servers: { a: { type: 'stdio', command: 'a', args: [], env: {} } }, all: [] });
    expect(kept.servers).toEqual({ a: { type: 'stdio', command: 'a', args: [] } });
  });
});

describe('the names of a server\'s variables', () => {
  it('are plain names, and none of the hopper\'s', () => {
    expect(mcpEnvProblem(SECRET)).toBeUndefined();
    expect(mcpEnvProblem({ 'A-B': { value: 'x' } })).toContain('"A-B"');
    expect(mcpEnvProblem({ HOPPER_TOKEN_FILE: { value: 'x' } })).toContain('HOPPER_');
  });

  it('need a value', () => {
    expect(mcpEnvProblem({ PROJECT: { value: '' } })).toBe('give PROJECT a value');
  });
});

describe('the SpannerCG presets', () => {
  it('start its MCP server over stdio, attached, with no daemon that outlives the server', () => {
    for (const p of MCP_PRESETS) {
      expect(p.server).toMatchObject({ type: 'stdio', command: 'spannercg', args: ['serve', '--mcp'], attach: true });
      expect(p.server.env!.SPANNERCG_NO_DAEMON).toEqual({ value: '1' });
    }
    expect(MCP_PRESETS.map((p) => p.id)).toEqual(['spannercg-cloud', 'spannercg-omni']);
  });

  it('take the reader credentials of Cloud Spanner from the vault, and are not saved before a person names the instance', () => {
    const cloud = MCP_PRESETS[0]!.server.env!;
    expect(cloud.GOOGLE_APPLICATION_CREDENTIALS).toEqual({ file: 'SPANNERCG_READER' });
    expect(mcpEnvProblem(cloud)).toMatch(/^give SPANNERCG_SPANNER_\w+ a value$/);
    expect(mcpEnvProblem(MCP_PRESETS[1]!.server.env!)).toBeUndefined();
  });
});
