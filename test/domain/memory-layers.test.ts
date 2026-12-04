// Memory layers (issue #3174 part 4, src/domain/memory-layers.ts): the layer of each kind, each layer's setting per
// repository, which entries a layer offers, which lines a job learns, and the settings record's `layers`.
import { describe, expect, it } from 'vitest';
import {
  MEMORY_KIND_LAYERS, memoryJobLearns, memoryKindsText, memoryLayerOf, memoryLayersFor, memoryLayerOffers,
} from '../../src/domain/memory-layers.ts';
import { memoryLinesOf, memoryOffer, memorySettingsOf, memorySettingsProblem, type MemoryEntry } from '../../src/domain/repo-memory.ts';

const NOW = new Date('2026-12-03T12:00:00.000Z');
const daysAgo = (d: number): string => new Date(NOW.getTime() - d * 86_400_000).toISOString();
const entry = (over: Partial<MemoryEntry> = {}): MemoryEntry => ({
  id: '11111111-2222-4333-8444-555555555555', repo: 'acme/app', kind: 'convention', text: 'Run npm run check.', state: 'approved',
  confidence: 1, trust: 'person', createdAt: daysAgo(1), updatedAt: daysAgo(1), by: 'Pat', ...over,
});

describe('memory layers', () => {
  it('convention and fix are the projects and lessons layers, on by default; every other layer is off', () => {
    expect(memoryLayerOf({ kind: 'convention' })).toBe('projects');
    expect(memoryLayerOf({ kind: 'fix' })).toBe('lessons');
    expect(MEMORY_KIND_LAYERS).toMatchObject({ preference: 'preferences', daily: 'daily', fact: 'facts', episode: 'episodes', lesson: 'lessons' });
    const layers = memoryLayersFor(memorySettingsOf(undefined), 'acme/app');
    expect(Object.entries(layers).filter(([, r]) => r.on).map(([l]) => l)).toEqual(['projects', 'lessons']);
    expect(layers.daily).toEqual({ on: false, expireDays: 7, minConfidence: 0 });
    expect(layers.facts).toEqual({ on: false, expireDays: 180, minConfidence: 0.7 });
  });

  it('per repository: the owner\'s on or off, then the repository\'s, over the settings\' layers', () => {
    const s = memorySettingsOf({ layers: { facts: { on: true, minConfidence: 0.8 } }, repos: { 'acme/*': { layers: { facts: false } }, 'Acme/Lib': { layers: { facts: true } } } });
    expect(memoryLayersFor(s, 'zed/app').facts).toEqual({ on: true, expireDays: 180, minConfidence: 0.8 });
    expect(memoryLayersFor(s, 'acme/app').facts.on).toBe(false);
    expect(memoryLayersFor(s, 'acme/lib').facts.on).toBe(true);
  });

  it('a layer offers an entry only while it is on, the entry is young enough for it, and confident enough', () => {
    const s = memorySettingsOf({ layers: { daily: { on: true }, facts: { on: true } } });
    const layers = memoryLayersFor(s, 'acme/app');
    expect(memoryLayerOffers(entry({ kind: 'daily', updatedAt: daysAgo(6) }), layers, NOW)).toBe(true);
    expect(memoryLayerOffers(entry({ kind: 'daily', updatedAt: daysAgo(8) }), layers, NOW)).toBe(false);
    expect(memoryLayerOffers(entry({ kind: 'fact', confidence: 0.6 }), layers, NOW)).toBe(false);
    expect(memoryLayerOffers(entry({ kind: 'fact', confidence: 0.7 }), layers, NOW)).toBe(true);
    expect(memoryLayerOffers(entry({ kind: 'episode' }), layers, NOW)).toBe(false);
  });

  it('a job is offered only the entries of the layers on for its repository, the size cap still applies', () => {
    const s = memorySettingsOf({ layers: { facts: { on: true } }, repos: { 'acme/*': { layers: { lessons: false } } } });
    const entries = [entry({ kind: 'fact', text: 'fact' }), entry({ kind: 'fix', text: 'fix' }), entry({ kind: 'episode', text: 'episode' }), entry({ text: 'convention' })];
    expect(memoryOffer(entries, s, NOW).entries.map((e) => e.text).sort()).toEqual(['convention', 'fact']);
    expect(memoryOffer(entries, memorySettingsOf(undefined), NOW).entries.map((e) => e.text).sort()).toEqual(['convention', 'fix']);
  });

  it('a job learns a line of a layer that is on, never a preference', () => {
    const on = memoryLayersFor(memorySettingsOf({ layers: { preferences: { on: true }, episodes: { on: true } } }), 'acme/app');
    expect(memoryJobLearns('episode', on)).toBe(true);
    expect(memoryJobLearns('preference', on)).toBe(false);
    expect(memoryJobLearns('fact', on)).toBe(false);
    expect(memoryLinesOf('HOPPER_MEMORY fact src/store: The store is Postgres.\nHOPPER_MEMORY episode: Moved the tests.')).toEqual([
      { learned: { kind: 'fact', area: 'src/store', text: 'The store is Postgres.' } }, { learned: { kind: 'episode', text: 'Moved the tests.' } },
    ]);
  });

  it('a job is told the kinds of line it may write besides convention and fix', () => {
    expect(memoryKindsText(memoryLayersFor(memorySettingsOf(undefined), 'acme/app'))).toBe('');
    const text = memoryKindsText(memoryLayersFor(memorySettingsOf({ layers: { facts: { on: true }, preferences: { on: true } } }), 'acme/app'));
    expect(text).toContain('HOPPER_MEMORY lesson:');
    expect(text).toContain('HOPPER_MEMORY fact:');
    expect(text).not.toContain('preference');
  });

  it.each([
    [{ layers: [] }, /layers is a map/], [{ layers: { notes: {} } }, /no memory layer/], [{ layers: { facts: { on: 1 } } }, /true or false/],
    [{ layers: { daily: { expireDays: 0 } } }, /1 to 3650/], [{ layers: { facts: { minConfidence: 2 } } }, /0 to 1/],
    [{ layers: { facts: { colour: 1 } } }, /holds only/], [{ repos: { 'a/b': { layers: { facts: 'on' } } } }, /true or false/],
    [{ repos: { 'a/b': { layers: { notes: true } } } }, /holds only layers/],
  ])('%j is refused', (raw, why) => expect(memorySettingsProblem(raw)).toMatch(why));

  it('a full record with layers is kept', () => {
    expect(memorySettingsProblem({ layers: { daily: { on: true, expireDays: 3 }, facts: { on: true, minConfidence: 0.9 } }, repos: { 'acme/*': { on: true, layers: { daily: false } } } })).toBeUndefined();
  });
});
