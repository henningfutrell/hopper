// Issue #3178 part 7: the words Settings → Workflows shows, and the JSON a person types, read before a call.
import { describe, expect, it } from 'vitest';
import { instanceStateText, jsonObjectOf, stepText, verdictText } from '../../ui/src/model/workflows.ts';

describe('the workflows UI model (issue #3178 part 7)', () => {
  it('reads a JSON object, and says why text is none', () => {
    expect(jsonObjectOf('{"a":1}')).toEqual({ ok: true, value: { a: 1 } });
    expect(jsonObjectOf('  ')).toEqual({ ok: true, value: {} });
    const bad = jsonObjectOf('{ not json');
    expect(bad.ok).toBe(false);
    expect(!bad.ok && bad.error).toMatch(/^not JSON/);
    expect(jsonObjectOf('[1]')).toEqual({ ok: false, error: 'not a JSON object' });
    expect(jsonObjectOf('3')).toEqual({ ok: false, error: 'not a JSON object' });
  });

  it('names a step as a person reads it', () => {
    expect(stepText('stage:build')).toBe('build');
    expect(stepText('round-2:workers')).toBe('round 2 workers');
    expect(stepText('round-2:judge')).toBe('round 2 judge');
    expect(stepText('other')).toBe('other');
  });

  it('says where an instance stands, with its outcome', () => {
    expect(instanceStateText({ state: 'running' })).toBe('running');
    expect(instanceStateText({ state: 'done', outcome: 'rounds_exhausted' })).toBe('done · rounds exhausted');
    expect(instanceStateText({ state: 'compensated', error: 'its job ended failed' })).toBe('compensated · its job ended failed');
  });

  it('says a verdict with its round and note', () => {
    expect(verdictText({ round: 1, verdict: 'accept', note: 'Good.' })).toBe('Round 1: accept — Good.');
    expect(verdictText({ round: 2, verdict: 'again' })).toBe('Round 2: again');
  });
});
