// Issue #3177 part 6: a conductor's isolated memory store. Pure: its key, which no job's repository can name, and what a turn
// is told of it.
import { describe, expect, it } from 'vitest';
import { conductorMemoryKey, conductorMemoryOn, conductorMemoryText, isConductorMemory } from '../../src/domain/conductor-memory.ts';
import { MEMORY_DEFAULTS, memoryEntryProblem, memoryRepoOf, type MemoryEntry } from '../../src/domain/repo-memory.ts';

const entry = (text: string): MemoryEntry => ({
  id: '0123abcd-0000-0000-0000-000000000000', repo: conductorMemoryKey('c1'), kind: 'convention', text, state: 'approved', confidence: 0.5,
  createdAt: '2026-12-03T00:00:00Z', updatedAt: '2026-12-03T00:00:00Z', by: 'job j1', trust: 'job', sourceJobId: 'j1',
});

describe('a conductor\'s memory store (issue #3177 part 6)', () => {
  it('has a key that no job\'s repository and no person\'s entry can name', () => {
    const key = conductorMemoryKey('c1');
    expect(key).toBe('conductor:c1');
    expect(isConductorMemory(key)).toBe(true);
    expect(isConductorMemory('conductor/c1')).toBe(false);
    expect(memoryRepoOf(key)).toBeUndefined();
    expect(memoryEntryProblem({ repo: key })).toBeDefined();
  });

  it('is on unless the conductor or the user\'s memory turns it off', () => {
    expect(conductorMemoryOn({}, MEMORY_DEFAULTS)).toBe(true);
    expect(conductorMemoryOn({ memory: false }, MEMORY_DEFAULTS)).toBe(false);
    expect(conductorMemoryOn({ memory: true }, { ...MEMORY_DEFAULTS, on: false })).toBe(false);
  });

  it('tells a turn its entries, that they are its own, and how to keep one', () => {
    const text = conductorMemoryText({ entries: [entry('Release notes live in the release issue.')], left: 2 }, true, 'convention, fix');
    expect(text).toContain('[hopper conductor memory]');
    expect(text).toContain('- 0123abcd (convention) Release notes live in the release issue.');
    expect(text).toContain('(2 more entries do not fit.)');
    expect(text).toContain('told to no other job and no other conductor');
    expect(text).toContain('from the global store and from private stores that name you');
    expect(text).toContain('HOPPER_MEMORY <kind>: <text>');
    expect(text).toContain('convention, fix');
    expect(conductorMemoryText({ entries: [], left: 0 }, true, 'convention, fix')).toContain('keeps no memory entry of yours yet');
  });
});
