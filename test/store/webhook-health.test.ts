// Issue #3346: a subscription's signing mode, kept in its row, and its delivery health — its consecutive failed attempts,
// counted in the row so two hosts on one database count each attempt once, the last failure and the last delivery.
import { describe, expect, it } from 'vitest';
import { fixedClock, useTempStore } from './helpers.ts';

const t = useTempStore();
const input = { name: 'hook', url: 'http://127.0.0.1:9/h', events: ['*'], active: true };

describe('webhook signing mode', () => {
  it('a subscription added with none signs as the hopper; add and update keep the mode given', () => {
    const s = t.open(t.url());
    const a = s.webhooks.add(input)!;
    expect(a.signing).toEqual({ mode: 'hopper' });
    const b = s.webhooks.add({ ...input, name: 'stripe', signing: { mode: 'stripe', header: 'X-Sig' } })!;
    expect(s.webhooks.get(b.id)!.signing).toEqual({ mode: 'stripe', header: 'X-Sig' });
    expect(s.webhooks.update(a.id, { signing: { mode: 'github' } })!.signing).toEqual({ mode: 'github' });
    expect(s.webhooks.update(a.id, { active: false })!.signing).toEqual({ mode: 'github' });
    s.close();
  });
});

describe('webhook delivery health', () => {
  it('counts consecutive failures, keeps the last one, and a delivery that went through resets the count', () => {
    const clock = fixedClock();
    const s = t.open(t.url(), clock);
    const w = s.webhooks.add(input)!;
    expect(w.health).toEqual({ failures: 0, failing: false });
    expect(s.webhooks.attempted(w.id, { ok: false, statusCode: 401, error: 'HTTP 401' })).toEqual({ before: 0, failures: 1 });
    expect(s.webhooks.attempted(w.id, { ok: false, statusCode: 401, error: 'HTTP 401' })).toEqual({ before: 1, failures: 2 });
    clock.set('2026-10-02T10:05:00.000Z');
    expect(s.webhooks.attempted(w.id, { ok: false, error: 'fetch failed' })).toEqual({ before: 2, failures: 3 });
    expect(s.webhooks.get(w.id)!.health).toEqual({ failures: 3, failing: true, lastError: 'fetch failed', lastFailureAt: '2026-10-02T10:05:00.000Z' });
    clock.set('2026-10-02T10:06:00.000Z');
    expect(s.webhooks.attempted(w.id, { ok: true })).toEqual({ before: 3, failures: 0 });
    expect(s.webhooks.get(w.id)!.health).toEqual({
      failures: 0, failing: false, lastError: 'fetch failed', lastFailureAt: '2026-10-02T10:05:00.000Z', lastDeliveredAt: '2026-10-02T10:06:00.000Z',
    });
    expect(s.webhooks.attempted('nope', { ok: true })).toBeUndefined();
    s.close();
  });
});
