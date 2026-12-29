// Usage collectors (issue #3076 part 6): a collector's answer checked, and its calls as usage events of no job — each field
// checked, so a plugin's call that is not well typed or names no identifier keeps nothing it should not. Pure.
import { describe, expect, it } from 'vitest';
import { COLLECTED_MAX, collectedEvents, collectedProblem, isCollector } from '../../src/domain/usage-collectors.ts';

const READ = '2026-12-03T10:00:00.000Z';
const call = { id: 'r1', at: '2026-12-03T09:00:00Z', model: 'claude-opus-5-5', input: 100, output: 20, cacheRead: 300, cacheWrite: 0 };

describe('usage collectors (issue #3076 part 6)', () => {
  it('knows a collector by its collect', () => {
    expect(isCollector({ name: 'a', poll: async () => [] })).toBe(false);
    expect(isCollector({ name: 'a', poll: async () => [], collect: async () => ({ calls: [], watermark: 'x' }) })).toBe(true);
  });

  it('refuses an answer that is not { calls, watermark }', () => {
    expect(collectedProblem({ calls: [], watermark: 'w' })).toBeUndefined();
    expect(collectedProblem(undefined)).toContain('an object');
    expect(collectedProblem({ watermark: 'w' })).toContain('calls');
    expect(collectedProblem({ calls: [], watermark: '' })).toContain('watermark');
    expect(collectedProblem({ calls: [], watermark: 'x'.repeat(501) })).toContain('watermark');
    expect(collectedProblem({ calls: Array.from({ length: COLLECTED_MAX + 1 }, () => call), watermark: 'w' })).toContain('more than');
  });

  it('keeps each call as an event of no job, of its collector, with only checked fields', () => {
    const [e] = collectedEvents('billing', [{ ...call, harness: 'codex', provider: 'openai', account: 'org-1', durationMs: 300, status: 'error', retries: 2 }], READ);
    expect(e).toMatchObject({ jobId: '', session: 'collector:billing', source: 'collector', harness: 'codex', provider: 'openai', account: 'org-1', readAt: READ, durationMs: 300, status: 'error', retries: 2 });
    expect(e).not.toHaveProperty('costUsd');
    const odd = collectedEvents('billing', [{ ...call, harness: 'Bad Name', status: 'maybe' as 'ok', durationMs: '5' as unknown as number, account: 'a b', machineId: 'm1' }], READ)[0]!;
    expect(odd.harness).toBe('collector');
    expect(odd).not.toHaveProperty('status');
    expect(odd).not.toHaveProperty('durationMs');
    expect(odd).not.toHaveProperty('account');
    expect(odd.machineId).toBe('m1');
  });

  it('drops a call with no identifier, or a count that is no whole number from 0', () => {
    expect(collectedEvents('b', [{ ...call, model: 'a prompt text' }, { ...call, id: '' }, { ...call, input: -1 }, { ...call, output: 1.5 }, null as unknown as typeof call], READ)).toEqual([]);
  });
});
