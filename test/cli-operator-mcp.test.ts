// `hopper mcp` (issue #3456 part 3): the shared MCP servers' last checks, and a check now; exit 1 while one fails.
import { describe, expect, it } from 'vitest';
import { perform } from '../src/cli-operator-call.ts';
import { mcpCall } from '../src/cli-operator-mcp.ts';

const health = (state: string) => ({ settings: {}, checks: [{ server: 'echo', state }] });

describe('hopper mcp', () => {
  it('prints the checks and exits 1 while one fails', async () => {
    const out: string[] = [];
    expect(mcpCall([])).toMatchObject({ role: 'viewer', path: '/api/mcp-registry' });
    expect(await perform(mcpCall([]), async () => ({ registry: {}, health: health('failing') }), { out: (t) => out.push(t) })).toBe(1);
    expect(JSON.parse(out.join(''))).toEqual(health('failing'));
    expect(await perform(mcpCall([]), async () => ({ health: health('unchecked') }), { out: () => {} })).toBe(0);
  });

  it('checks one server, or all', async () => {
    const sent: unknown[] = [];
    const send = async (_path: string, body?: unknown) => { sent.push(body); return health('reachable'); };
    expect(await perform(mcpCall(['check', 'echo']), send, { out: () => {} })).toBe(0);
    expect(await perform(mcpCall(['check']), send, { out: () => {} })).toBe(0);
    expect(sent).toEqual([{ server: 'echo' }, {}]);
    expect(() => mcpCall(['list'])).toThrow(/^usage: hopper mcp/);
  });

  it('saves, runs, grants and lists the refresh of a shared index (part 4)', async () => {
    const body = async (args: string[]) => mcpCall(['refresh', ...args]).body!(async () => ({}));
    expect(await body(['save', 'graph', 'octo/tools', '--template', 'writer', '--env', 'A=b=c', '--file', 'K=WRITER', '--secret', 'T=TOK', '--scip', 'x', '--timeout', '60', '--off']))
      .toEqual({ action: 'save', server: 'graph', repo: 'octo/tools', template: 'writer', env: { A: { value: 'b=c' }, K: { file: 'WRITER' }, T: { secret: 'TOK' } }, scip: ['x'], timeoutSeconds: 60, on: false });
    expect(await body(['save', 'graph', 'octo/tools', '--on'])).toEqual({ action: 'save', server: 'graph', repo: 'octo/tools', on: true });
    for (const action of ['run', 'grant', 'revoke', 'remove']) {
      expect(mcpCall(['refresh', action, 'graph', 'octo/tools'])).toMatchObject({ role: 'admin', path: '/ui/api/mcp-registry/refresh' });
      expect(await body([action, 'graph', 'octo/tools'])).toEqual({ action, server: 'graph', repo: 'octo/tools' });
    }
    expect(mcpCall(['refresh', 'runs', 'graph', 'octo/tools']).path).toBe('/api/mcp-registry/refresh?server=graph&repo=octo%2Ftools');
    const view = (outcome: string) => async () => ({ refreshes: [{ on: true, lastRun: { outcome } }] });
    expect(await perform(mcpCall(['refresh']), view('failed'), { out: () => {} })).toBe(1);
    expect(await perform(mcpCall(['refresh']), view('succeeded'), { out: () => {} })).toBe(0);
    for (const bad of [['run', 'graph'], ['nope', 'graph', 'a/b'], ['save', 'graph', 'a/b', '--on', '--off'], ['save', 'graph', 'a/b', '--env', 'x'], ['run', 'graph', 'a/b', '--on']]) expect(() => mcpCall(['refresh', ...bad])).toThrow(/^usage: hopper mcp refresh/);
  });
});
