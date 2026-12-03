// The usage collectors in Settings (issue #3076 part 6): what each collector last did, and the change a save sends. Pure.
import { describe, expect, it } from 'vitest';
import { DEFAULT_USAGE_PULL_SETTINGS } from '../../src/domain/usage-pull-settings.ts';
import { collectorLine, usageCollectorsDraft, usageCollectorsPatch } from '../../ui/src/model/usage-collectors.ts';

const C = DEFAULT_USAGE_PULL_SETTINGS.collectors;

describe('the usage collectors form (issue #3076 part 6)', () => {
  it('says what each collector last did', () => {
    expect(collectorLine({ name: 'b', on: false })).toBe('Off.');
    expect(collectorLine({ name: 'b', on: true })).toBe('Not collected yet.');
    expect(collectorLine({ name: 'b', on: true, lastCollectedAt: '2026-12-03T10:00:00Z', lastCalls: 5, lastKept: 4 })).toBe('Last collected 5 calls (4 new) at 2026-12-03T10:00:00Z.');
    expect(collectorLine({ name: 'b', on: true, lastCollectedAt: 'x', lastError: 'HTTP 503' })).toBe('Its last collect failed: HTTP 503.');
  });

  it('sends only what changed, and refuses a draft that cannot be kept', () => {
    const d = usageCollectorsDraft(C);
    expect(usageCollectorsPatch(C, d)).toEqual({ ok: true, patch: undefined });
    expect(usageCollectorsPatch(C, { ...d, on: ['b', 'a', 'b'], intervalSeconds: '60' })).toEqual({ ok: true, patch: { collectors: { on: ['a', 'b'], intervalSeconds: 60 } } });
    expect(usageCollectorsPatch({ ...C, on: ['a', 'b'] }, { ...d, on: ['b', 'a'] })).toEqual({ ok: true, patch: undefined });
    expect(usageCollectorsPatch(C, { ...d, intervalSeconds: '5' })).toEqual({ ok: false, error: 'Interval: a whole number from 10 to 86400' });
    expect(usageCollectorsPatch(C, { ...d, lookbackDays: '0' })).toEqual({ ok: false, error: 'First collect reads back: a whole number of days from 1 to 3650' });
  });
});
