// Issue #3456: a herdr-claude job with registry servers attached: its Claude starts with their config beside its own servers,
// never strict, and the engine is told what it got. With none attached, the arguments are as before (executor-run.test.ts).
import { describe, expect, it } from 'vitest';
import { contextFor, jobWith, setup } from './support.ts';

const DONE = { output: ['● Wrote hello.txt.', '  HOPPER_DONE'] };
const PATH = '/w/s/credentials/hopper/mcp-attach/.mcp.json';

describe('a herdr-claude job with attached servers', () => {
  it('starts Claude with their config, not strict, and says which it got', async () => {
    const { herdr, executor } = setup({ turns: [DONE] });
    const told: unknown[] = [];
    const { ctx } = contextFor(jobWith({ prompt: 'go' }));
    ctx.credentials = async () => ({ HOPPER_MCP_ATTACH: PATH, HOPPER_MCP_ATTACH_SERVERS: JSON.stringify([{ name: 'fs', type: 'stdio', command: 'mcp-fs', args: [] }]) });
    ctx.mcpServers = (harness, given, leftOut) => { told.push({ harness, given, leftOut }); };
    expect(await executor.run(ctx)).toMatchObject({ kind: 'finished' });
    const args = herdr.agentStarts[0]!.args;
    expect(args[args.indexOf('--mcp-config') + 1]).toBe(PATH);
    expect(args[args.indexOf('--mcp-config') + 2]).toMatch(/^--/);
    expect(args).not.toContain('--strict-mcp-config');
    expect(told).toEqual([{ harness: 'claude-code', given: ['fs'], leftOut: [] }]);
  });

  it('says the registry\'s servers are its only ones while a control is on (part 5)', async () => {
    const { herdr, executor } = setup({ turns: [DONE] });
    const told: unknown[] = [];
    const { ctx } = contextFor(jobWith({ prompt: 'go' }));
    ctx.credentials = async () => ({ HOPPER_MCP_CONFIG: '/w/s/credentials/hopper/mcp.json', HOPPER_MCP_SERVERS: '["docs"]' });
    ctx.mcpServers = (harness, given, leftOut, only) => { told.push({ harness, given, leftOut, only }); };
    expect(await executor.run(ctx)).toMatchObject({ kind: 'finished' });
    expect(herdr.agentStarts[0]!.args).toContain('--strict-mcp-config');
    expect(told).toEqual([{ harness: 'claude-code', given: ['docs'], leftOut: [], only: true }]);
  });

  it('does not start when a server fails its check and the setting fails the job (part 3)', async () => {
    const { herdr, executor } = setup({ turns: [DONE] });
    const { ctx } = contextFor(jobWith({ prompt: 'go' }));
    ctx.credentials = async () => ({ HOPPER_MCP_FAIL_JOB: 'the shared MCP server fs is not usable: gone' });
    expect(await executor.run(ctx)).toMatchObject({ kind: 'failed', error: 'the shared MCP server fs is not usable: gone' });
    expect(herdr.agentStarts).toEqual([]);
  });
});
