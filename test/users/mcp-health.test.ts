// Issue #3456 part 3: the checks of the MCP registry's servers — a real remote server on loopback, reachable then stopped —,
// when each is due, what a job that starts is told, and one event for a change.
import { afterEach, describe, expect, it } from 'vitest';
import type { McpHealthSettings, McpProbeFound } from '../../src/domain/mcp-health.ts';
import type { McpRegistrySettings } from '../../src/domain/mcp-registry.ts';
import type { MachineSnapshot } from '../../src/domain/types.ts';
import { createMcpHealth, type McpHealth } from '../../src/users/mcp-health.ts';
import { startFakeMcpServer, type FakeMcpServer } from '../support/fake-mcp-server.ts';

const machine = (id: string): MachineSnapshot => ({ id, label: id, maxLanes: 1, online: true, executors: [] });
const stdio = { type: 'stdio' as const, command: 'mcp-fs', args: [], attach: true };
const made: McpHealth[] = [], fakes: FakeMcpServer[] = [];
afterEach(async () => { for (const h of made.splice(0)) await h.stop(); for (const f of fakes.splice(0)) await f.close(); });

function setup(servers: McpRegistrySettings['servers']) {
  const t = {
    now: Date.parse('2026-12-22T10:00:00Z'), events: [] as { type: string; data: unknown }[], probed: [] as string[], settings: undefined as Partial<McpHealthSettings> | undefined,
    registry: { servers, all: Object.keys(servers), orgs: {}, repos: {}, machines: {} } as McpRegistrySettings,
    machines: [machine('a'), machine('b')], found: {} as Record<string, McpProbeFound>, health: undefined as unknown as McpHealth,
  };
  t.health = createMcpHealth({
    store: { events: { append: (e) => { t.events.push({ type: e.type, data: e.data }); } }, settings: { getMcpRegistry: () => t.registry, getMcpHealth: () => t.settings } },
    secrets: { headers: (_r, server) => (server === 'sealed' ? { missing: 'authorization', why: 'no secret is set for it' } : { headers: {} }) },
    machines: async () => t.machines, probe: async (m) => { t.probed.push(m.id); return t.found[m.id] ?? { node: 'v24.1.0', command: true, tools: ['read'] }; },
    clock: { now: () => new Date(t.now) }, log: () => undefined, timeoutMs: 2000,
  });
  made.push(t.health);
  return t;
}

describe('the checks of the MCP registry\'s servers', () => {
  it('a remote server is reachable, then failing once stopped: told once, and told again when it works', async () => {
    const fake = await startFakeMcpServer();
    const t = setup({ echo: { type: 'http', url: fake.url, attach: true } });
    expect((await t.health.check('echo')).checks).toEqual([{ server: 'echo', state: 'reachable', tools: ['echo'], at: '2026-12-22T10:00:00.000Z', since: '2026-12-22T10:00:00.000Z' }]);
    expect(t.health.failing('a')).toEqual({ servers: {}, failJob: false });
    await fake.close();
    await t.health.check();
    t.now += 60_000;
    const [c] = (await t.health.check()).checks;
    expect(c).toMatchObject({ state: 'failing', why: expect.stringContaining('ECONNREFUSED'), at: '2026-12-22T10:01:00.000Z', since: '2026-12-22T10:00:00.000Z' });
    expect(t.health.failing('a').servers).toEqual({ echo: c!.why });
    expect(t.health.failingAttached()).toEqual([c]);
    expect(t.events).toEqual([{ type: 'mcp_server.failing', data: { server: 'echo', why: c!.why } }]);
    const back = await startFakeMcpServer();
    fakes.push(back);
    t.registry = { ...t.registry, servers: { echo: { type: 'http', url: back.url, attach: true } } };
    expect(t.health.failing('a').servers).toEqual({}); // the check was of another definition
    await t.health.check();
    expect(t.events.at(-1)).toEqual({ type: 'mcp_server.recovered', data: { server: 'echo' } });
  }, 20_000);

  it('a header with no secret is failing, and says which', async () => {
    const t = setup({ sealed: { type: 'http', url: 'http://127.0.0.1:9/', headers: ['authorization'] } });
    expect((await t.health.check()).checks[0]).toMatchObject({ state: 'failing', why: 'the secret of header authorization: no secret is set for it' });
    expect(t.health.failingAttached()).toEqual([]); // not attached: no job is given it
  });

  it('a stdio server fails only the jobs of the machine it fails on, after a second try', async () => {
    const t = setup({ fs: stdio });
    t.found.b = { node: 'v24.1.0', command: false };
    await t.health.tick();
    expect(t.probed.sort()).toEqual(['a', 'b', 'b']);
    expect(t.health.failing('a').servers).toEqual({});
    expect(t.health.failing('b').servers).toEqual({ fs: 'b has no command mcp-fs' });
    t.settings = { onFailing: 'fail-job' };
    expect(t.health.failing('b').failJob).toBe(true);
  });

  it('is due again after its interval, after a change, and for a machine that came back; never with 0', async () => {
    const t = setup({ fs: stdio });
    const probes = async () => { t.probed.length = 0; await t.health.tick(); return t.probed.sort(); };
    expect(await probes()).toEqual(['a', 'b']);
    t.now += 14 * 60_000;
    expect(await probes()).toEqual([]);
    t.now += 60_000;
    expect(await probes()).toEqual(['a', 'b']);
    t.registry = { ...t.registry, servers: { fs: { ...stdio, args: ['--ro'] } } };
    expect(await probes()).toEqual(['a', 'b']);
    t.machines = [machine('a'), { ...machine('b'), online: false }];
    expect(await probes()).toEqual([]);
    expect(t.health.view().checks.map((c) => c.machine)).toEqual(['a']);
    t.machines = [machine('a'), machine('b')];
    expect(await probes()).toEqual(['b']);
    t.settings = { everyMinutes: 0 };
    t.now += 24 * 60 * 60_000;
    expect(await probes()).toEqual([]);
  });

  it('two asks at once make one check', async () => {
    const t = setup({ fs: stdio });
    await Promise.all([t.health.check('fs'), t.health.check('fs')]);
    expect(t.probed.sort()).toEqual(['a', 'b']);
  });
});
