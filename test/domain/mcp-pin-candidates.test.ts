// Issue #3176 part 17 (design.md "Pins on first use"): the hashes a job's pin gateway saw for a tool with no pin are pin
// candidates, and an admin accepts them as the tools' pins. Pure.
//
// Feature: pins on first use
//   Scenario: a tool with no pin that jobs saw with one hash is a candidate; a pinned tool, or a server not in the registry, is not
//   Scenario: a tool seen with two hashes is a candidate in conflict, and is not accepted
//   Scenario: accepting keeps the other pins, and refuses a server or tool with no candidate
import { describe, expect, it } from 'vitest';
import { acceptMcpPins, mcpPinCandidates, type McpPinSeen } from '../../src/domain/mcp-pin-candidates.ts';
import type { McpRegistrySettings } from '../../src/domain/mcp-registry.ts';

const A = 'a'.repeat(64), B = 'b'.repeat(64), C = 'c'.repeat(64);
const registry: McpRegistrySettings = {
  servers: { fs: { type: 'stdio', command: 'mcp-fs', args: [], pins: { read: C } }, docs: { type: 'http', url: 'https://mcp.example/docs' } },
  all: ['fs', 'docs'], orgs: {}, repos: {}, machines: {},
};
const seen: McpPinSeen[] = [
  { server: 'fs', tool: 'write', hash: A, jobId: 'j1', at: '2026-12-04T10:00:00.000Z' },
  { server: 'fs', tool: 'write', hash: A, jobId: 'j2', at: '2026-12-04T11:00:00.000Z' },
  { server: 'fs', tool: 'read', hash: B, jobId: 'j1', at: '2026-12-04T10:00:00.000Z' },
  { server: 'docs', tool: 'search', hash: A, jobId: 'j1', at: '2026-12-04T10:00:00.000Z' },
  { server: 'docs', tool: 'search', hash: B, jobId: 'j3', at: '2026-12-04T09:00:00.000Z' },
  { server: 'gone', tool: 'x', hash: A, jobId: 'j1', at: '2026-12-04T10:00:00.000Z' },
];

describe('pin candidates (issue #3176 part 17)', () => {
  it('lists the tools with no pin that jobs saw, each hash with its jobs and when it was first seen', () => {
    expect(mcpPinCandidates(registry, seen)).toEqual([
      { server: 'docs', tool: 'search', hashes: [{ hash: B, jobs: 1, firstAt: '2026-12-04T09:00:00.000Z' }, { hash: A, jobs: 1, firstAt: '2026-12-04T10:00:00.000Z' }] },
      { server: 'fs', tool: 'write', hashes: [{ hash: A, jobs: 2, firstAt: '2026-12-04T10:00:00.000Z' }] },
    ]);
  });

  it('accepts every candidate of a server with one hash, and keeps its other pins', () => {
    const r = acceptMcpPins(registry, mcpPinCandidates(registry, seen), 'fs');
    expect(r).toEqual({ accepted: ['write'], registry: { ...registry, servers: { ...registry.servers, fs: { type: 'stdio', command: 'mcp-fs', args: [], pins: { read: C, write: A } } } } });
  });

  it('refuses a tool in conflict, a tool with no candidate, a server not in the registry and a server with nothing to accept', () => {
    const candidates = mcpPinCandidates(registry, seen);
    expect(acceptMcpPins(registry, candidates, 'docs', ['search'])).toEqual({ refused: 409, error: expect.stringContaining('search') });
    expect(acceptMcpPins(registry, candidates, 'docs')).toEqual({ refused: 409, error: expect.stringContaining('nothing') });
    expect(acceptMcpPins(registry, candidates, 'fs', ['read'])).toEqual({ refused: 404, error: expect.stringContaining('read') });
    expect(acceptMcpPins(registry, candidates, 'gone')).toEqual({ refused: 404, error: expect.stringContaining('gone') });
  });
});
