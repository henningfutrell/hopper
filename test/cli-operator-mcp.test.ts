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
});
