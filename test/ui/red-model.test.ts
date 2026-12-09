// The health list in the UI (issue #3341, ui/src/model/red.ts): GET /api/red read with care, the banner's line while a part
// is red and none when nothing is, the UI's sources the same as the daemon's, and the settings form's patch.
import { describe, expect, it } from 'vitest';
import { RED_SOURCES as DAEMON_SOURCES } from '../../src/domain/red.ts';
import { asRedList, RED_SOURCES, redBannerLine, redSettingsPatch } from '../../ui/src/model/red.ts';

const item = (id: string, what: string, clearedAt?: string) => ({
  id, source: 'lane', subsystem: 'm/lane-1', severity: 'critical', what, firstSeen: 't', lastSeen: 't', count: 1, related: {}, cause: 'c', fix: { text: 'f' }, ...(clearedAt ? { clearedAt } : {}),
});

describe('the health list in the UI', () => {
  it('names the same sources as the daemon', () => {
    expect(RED_SOURCES).toEqual(DAEMON_SOURCES);
  });

  it('reads the list, leaving out what is not an item', () => {
    expect(asRedList(null)).toBeNull();
    expect(asRedList({ at: 'now', red: 1, items: [item('a', 'A'), { id: 'b' }] })?.items.map((i) => i.id)).toEqual(['a']);
  });

  it('says how many parts are red and names the first ones; nothing when none is red', () => {
    expect(redBannerLine(null)).toBeNull();
    expect(redBannerLine(asRedList({ at: 'now', red: 0, items: [item('a', 'A', 'then')] }))).toBeNull();
    expect(redBannerLine(asRedList({ at: 'now', red: 1, items: [item('a', 'Lane out')] }))).toBe('1 part of the hopper is red: Lane out');
    expect(redBannerLine(asRedList({ at: 'now', red: 4, items: ['A', 'B', 'C', 'D'].map((w) => item(w, w)) }))).toBe('4 parts of the hopper are red: A; B; C; …');
  });

  it('sends only what changed, and says why a value cannot be saved', () => {
    const saved = { off: [], criticalAt: 3, clearedMinutes: 60, windowHours: 24 };
    expect(redSettingsPatch(saved, { off: [], criticalAt: '3', clearedMinutes: '60', windowHours: '24' })).toEqual({ ok: true });
    expect(redSettingsPatch(saved, { off: ['lane'], criticalAt: '5', clearedMinutes: '60', windowHours: '24' })).toEqual({ ok: true, patch: { off: ['lane'], criticalAt: 5 } });
    expect(redSettingsPatch(saved, { off: [], criticalAt: '0', clearedMinutes: '60', windowHours: '24' })).toEqual({ ok: false, error: 'Critical from 1 to 1000 failures.' });
    expect(redSettingsPatch(saved, { off: [], criticalAt: '3', clearedMinutes: '60', windowHours: '0' })).toEqual({ ok: false, error: 'Read 1 to 720 hours back.' });
  });
});
