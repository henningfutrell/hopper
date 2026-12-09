// The health list's settings and order (issue #3341, src/domain/red.ts): the settings over their defaults; the list leaves
// out the sources turned off and the items cleared longer ago than the knob's minutes, and puts red, then critical, first.
import { describe, expect, it } from 'vitest';
import { DEFAULT_RED_SETTINGS, redListOf, redSettingsOf, type RedItem } from '../../src/domain/red.ts';

const item = (over: Partial<RedItem>): RedItem => ({
  id: over.id ?? 'x', source: 'agent-call', subsystem: 'questions', severity: 'warning', what: 'w', firstSeen: '2026-12-09T10:00:00.000Z',
  lastSeen: '2026-12-09T10:00:00.000Z', count: 1, related: {}, cause: 'c', fix: { text: 'f' }, ...over,
});

describe('the health list settings', () => {
  it('are the defaults where a value is missing or out of bounds', () => {
    expect(redSettingsOf(undefined)).toEqual(DEFAULT_RED_SETTINGS);
    expect(redSettingsOf({ off: ['lane', 'nope' as never], criticalAt: 0, clearedMinutes: 0, windowHours: 99999 })).toEqual({ off: ['lane'], criticalAt: 3, clearedMinutes: 0, windowHours: 24 });
  });
});

describe('the health list', () => {
  const now = new Date('2026-12-09T12:00:00.000Z');
  it('lists red before cleared, critical before warning, newest first, and counts the red', () => {
    const list = redListOf([
      item({ id: 'old-warning', lastSeen: '2026-12-09T09:00:00.000Z' }),
      item({ id: 'cleared', clearedAt: '2026-12-09T11:30:00.000Z', severity: 'critical' }),
      item({ id: 'new-warning', lastSeen: '2026-12-09T11:00:00.000Z' }),
      item({ id: 'critical', severity: 'critical' }),
    ], DEFAULT_RED_SETTINGS, now);
    expect(list.items.map((i) => i.id)).toEqual(['critical', 'new-warning', 'old-warning', 'cleared']);
    expect(list).toMatchObject({ at: now.toISOString(), red: 3 });
  });

  it('leaves out a source turned off and an item cleared longer ago than the knob', () => {
    const items = [item({ id: 'lane', source: 'lane' }), item({ id: 'long-cleared', clearedAt: '2026-12-09T10:00:00.000Z' }), item({ id: 'just-cleared', clearedAt: '2026-12-09T11:59:00.000Z' })];
    expect(redListOf(items, { ...DEFAULT_RED_SETTINGS, off: ['lane'] }, now).items.map((i) => i.id)).toEqual(['just-cleared']);
    expect(redListOf(items, { ...DEFAULT_RED_SETTINGS, clearedMinutes: 0 }, now).items.map((i) => i.id)).toEqual(['lane']);
  });
});
