// Issue #3456 part 3: what a check of an MCP server says in plain words, which checks a server needs, and the knobs.
import { describe, expect, it } from 'vitest';
import { checkTargets, DEFAULT_MCP_HEALTH, mcpHealthSettingsOf, probeSpecOf, verdictOf } from '../../src/domain/mcp-health.ts';
import { MCP_PRESETS } from '../../src/domain/mcp-presets.ts';
import type { McpRegistrySettings } from '../../src/domain/mcp-registry.ts';
import type { MachineSnapshot } from '../../src/domain/types.ts';

const graph = MCP_PRESETS.find((p) => p.id === 'spannercg-omni')!.server, fs = { type: 'stdio' as const, command: 'mcp-fs', args: ['--ro'] };
const m = (id: string, over: Partial<MachineSnapshot> = {}): MachineSnapshot => ({ id, label: id, maxLanes: 1, online: true, executors: [], ...over });

describe('verdictOf', () => {
  it('names a missing SpannerCG CLI and an old or absent Node.js', () => {
    expect(verdictOf(graph, 'box', { node: 'v24.1.0', command: false })).toEqual({ state: 'failing', why: 'box has no command spannercg: install @google-cloud/spannercg there' });
    for (const old of ['v20.19.0', 'v22.15.1', 'v23.11.0']) expect(verdictOf(graph, 'box', { node: old, command: true, tools: [] })).toMatchObject({ state: 'failing', why: expect.stringMatching(new RegExp(`Node.js 22.16 or later.*${old}`)) });
    expect(verdictOf(graph, 'box', { noNode: true, command: true })).toMatchObject({ state: 'failing', why: expect.stringContaining('there is no Node.js there') });
    for (const good of ['v22.16.0', 'v24.0.0', 'v26.1.0']) expect(verdictOf(graph, 'box', { node: good, command: true, tools: ['x'] })).toEqual({ state: 'reachable', tools: ['x'] });
  });

  it('is unchecked, never failing, when the check itself could not say', () => {
    expect(verdictOf(fs, 'box', { problem: 'no link' }).state).toBe('unchecked');
    expect(verdictOf(fs, 'box', { noNode: true, command: true }).state).toBe('unchecked');
    expect(verdictOf(fs, 'box', { node: 'v24.0.0', command: true })).toMatchObject({ state: 'unchecked', why: expect.stringContaining('vault secret') });
    expect(verdictOf(fs, 'box', { node: 'v24.0.0', command: true, error: 'it ended' })).toEqual({ state: 'failing', why: 'on box: it ended' });
  });
});

it('probeSpecOf gives plain values only, and does not start a server that needs a vault secret', () => {
  expect(probeSpecOf({ ...fs, env: { A: { value: '1' } } })).toEqual({ command: 'mcp-fs', args: ['--ro'], env: { A: '1' }, start: true });
  expect(probeSpecOf({ ...fs, env: { A: { value: '1' }, K: { secret: 'KEY' } } })).toMatchObject({ env: { A: '1' }, start: false });
});

describe('checkTargets', () => {
  const s: McpRegistrySettings = {
    servers: { far: { type: 'http', url: 'https://mcp.example/' }, fs: { ...fs, attach: true }, own: fs, sealed: { ...fs, attach: true, env: { K: { secret: 'KEY' } } } },
    all: ['far', 'fs'], orgs: {}, repos: {}, machines: { b: ['far'] },
  };
  const machines = [m('a'), m('b'), m('off', { online: false }), m('win', { windows: true }), m('box', { template: { name: 't' } })];
  const names = (scheduled: boolean) => checkTargets(s, machines, Object.keys(s.servers), scheduled).map((t) => `${t.server}@${t.machine?.id ?? 'hopper'}`);
  it('starts an attached stdio server on each online machine its jobs run on; a secret one only on a box', () => {
    expect(names(true)).toEqual(['far@hopper', 'fs@a', 'fs@box', 'sealed@box']);
  });
  it('also starts one that is not attached when a person asks', () => {
    expect(names(false)).toEqual(['far@hopper', 'fs@a', 'fs@box', 'own@a', 'own@box', 'sealed@box']);
  });
});

it('mcpHealthSettingsOf keeps what is in bounds and defaults the rest', () => {
  expect(mcpHealthSettingsOf(undefined)).toEqual(DEFAULT_MCP_HEALTH);
  expect(mcpHealthSettingsOf({ everyMinutes: 0, onFailing: 'fail-job' })).toEqual({ everyMinutes: 0, onFailing: 'fail-job' });
  expect(mcpHealthSettingsOf({ everyMinutes: -1, onFailing: 'x' as never })).toEqual(DEFAULT_MCP_HEALTH);
});
