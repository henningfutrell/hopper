// Issue #3176 part 7: with the MCP registry on for a job, its Claude starts with the job's MCP config as its only one —
// `--strict-mcp-config` drops the repository's `.mcp.json`, the machine's own servers and plugins — and an `--mcp-config`
// the instance's arguments name is dropped. With it off (no HOPPER_MCP_CONFIG), the arguments are as before.
import { describe, expect, it } from 'vitest';
import { jobMcpArgs, mcpConfigPathOf, mcpRegistryRefusal, withMcpRegistry } from '../../src/executors/mcp-config.ts';
import { claudeArgsFor } from '../../src/executors/herdr/start.ts';

const PATH = '/w/.worktrees/@scratch/job-1/hopper/mcp.json';

describe('withMcpRegistry', () => {
  it('ends the arguments with the job\'s config, strict', () => {
    expect(withMcpRegistry(['--allowedTools', 'Read'], PATH)).toEqual(['--allowedTools', 'Read', '--strict-mcp-config', '--mcp-config', PATH]);
  });

  it('drops an --mcp-config the instance names, with each of its files, and keeps the rest', () => {
    const args = withMcpRegistry(claudeArgsFor(true, ['--mcp-config', 'a.json', 'b.json', '--verbose', '--mcp-config=c.json', '--strict-mcp-config']), PATH);
    expect(args.filter((a) => a.startsWith('--') && a.includes('mcp'))).toEqual(['--strict-mcp-config', '--mcp-config']);
    expect(args).not.toContain('a.json');
    expect(args).not.toContain('b.json');
    expect(args).toContain('--verbose');
    expect(args[0]).toBe('--dangerously-skip-permissions');
    expect(args.at(-1)).toBe(PATH);
  });
});

describe('mcpConfigPathOf', () => {
  it('is the job\'s config file while the control is on, else nothing', () => {
    expect(mcpConfigPathOf({ HOPPER_MCP_CONFIG: PATH })).toBe(PATH);
    expect(mcpConfigPathOf({ HOPPER_URL: 'http://hopper' })).toBeUndefined();
    expect(mcpConfigPathOf({ HOPPER_MCP_CONFIG: '' })).toBeUndefined();
  });

  it('a refusal names the agent and the control', () => {
    expect(mcpRegistryRefusal('codex')).toContain('codex');
    expect(mcpRegistryRefusal('codex')).toContain('MCP registry');
  });
});

// Issue #3456: with the control off and servers attached, Claude keeps its own servers, and the instance's `--mcp-config`.
describe('jobMcpArgs', () => {
  const own = ['--mcp-config', 'a.json', '--verbose'];
  it('adds the attached config beside the instance\'s own, not strict', () => {
    expect(jobMcpArgs(own, { HOPPER_MCP_ATTACH: PATH, HOPPER_MCP_ATTACH_SERVERS: JSON.stringify([{ name: 'fs', type: 'stdio', command: 'mcp-fs', args: [] }]) })).toEqual([...own, '--mcp-config', PATH]);
  });
  it('is strict while the control is on, and changes nothing with neither', () => {
    expect(jobMcpArgs(own, { HOPPER_MCP_CONFIG: PATH })).toEqual(['--verbose', '--strict-mcp-config', '--mcp-config', PATH]);
    expect(jobMcpArgs(own, {})).toEqual(own);
  });
});
