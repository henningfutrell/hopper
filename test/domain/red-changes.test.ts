// What changed between two health lists, and the summary /api/health carries (issue #3405, src/domain/red.ts): an item is
// new when it is red now and was not red before; it is a new critical one when it is critical now and was not a critical red
// item before (a warning that became critical counts); an item red before and not red now is gone. By item id. The summary
// counts the red items and the critical ones among them; a cleared item counts in neither.
import { describe, expect, it } from 'vitest';
import { redChanges, redSummaryOf, type RedItem, type RedList } from '../../src/domain/red.ts';

const item = (id: string, over: Partial<RedItem> = {}): RedItem => ({
  id, source: 'component-watcher', subsystem: 'ledger-github', severity: 'critical', what: `w ${id}`, firstSeen: '2026-12-14T10:00:00.000Z',
  lastSeen: '2026-12-14T10:00:00.000Z', count: 3, related: {}, cause: 'c', fix: { text: 'f' }, ...over,
});
const list = (at: string, items: RedItem[]): RedList => ({ at, red: items.filter((i) => i.clearedAt === undefined).length, items });

describe('the changes between two health lists (issue #3405)', () => {
  it('finds the new items, the new critical ones and the ones gone, by id', () => {
    const before = list('2026-12-14T10:00:00.000Z', [
      item('kept'), item('was-warning', { severity: 'warning' }), item('gone'), item('cleared-before', { clearedAt: '2026-12-14T09:00:00.000Z' }),
    ]);
    const after = list('2026-12-14T10:05:00.000Z', [
      item('kept', { firstSeen: '2026-12-14T10:04:00.000Z' }), item('was-warning'), item('new-warning', { severity: 'warning' }), item('new-critical'),
      item('cleared-before'), item('gone', { clearedAt: '2026-12-14T10:03:00.000Z' }),
    ]);
    const c = redChanges(before, after);
    expect(c.before).toBe('2026-12-14T10:00:00.000Z');
    expect(c.after).toBe('2026-12-14T10:05:00.000Z');
    expect(c.newCritical.map((i) => i.id)).toEqual(['was-warning', 'new-critical', 'cleared-before']);
    expect(c.new.map((i) => i.id)).toEqual(['new-warning', 'new-critical', 'cleared-before']);
    expect(c.gone.map((i) => i.id)).toEqual(['gone']);
  });

  it('finds nothing when the lists hold the same red items', () => {
    const l = list('2026-12-14T10:00:00.000Z', [item('a'), item('b', { severity: 'warning' })]);
    expect(redChanges(l, l)).toMatchObject({ newCritical: [], new: [], gone: [] });
  });
});

describe('the health list summary (issue #3405)', () => {
  it('counts the red items and the critical ones; a cleared item counts in neither', () => {
    const l = list('2026-12-14T10:00:00.000Z', [item('a'), item('b', { severity: 'warning' }), item('c', { clearedAt: '2026-12-14T09:59:00.000Z' })]);
    expect(redSummaryOf(l)).toEqual({ count: 2, critical: 1, at: '2026-12-14T10:00:00.000Z' });
    expect(redSummaryOf(list('t', []))).toEqual({ count: 0, critical: 0, at: 't' });
  });
});
