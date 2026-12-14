// The health list summaries /api/health answers (issue #3405, src/red/summary.ts): the health route reads no store, so it
// answers the last summary kept for the key and starts a read in the background when that one is older than the fresh time
// or there is none — after the answer, never inside it; one read at a time per key; a read that fails keeps the summary
// before; GET /api/red keeps the list it read.
import { describe, expect, it } from 'vitest';
import type { RedList } from '../../src/domain/red.ts';
import { createRedSummaries } from '../../src/red/summary.ts';

const listOf = (at: string, critical: number): RedList => ({
  at, red: critical,
  items: Array.from({ length: critical }, (_, n) => ({
    id: `i${n}`, source: 'lane' as const, subsystem: 'l', severity: 'critical' as const, what: 'w', firstSeen: at, lastSeen: at, count: 1, related: {}, cause: 'c', fix: { text: 'f' },
  })),
});

const tick = () => new Promise((r) => setImmediate(r));

describe('the health list summaries (issue #3405)', () => {
  it('answers none before the first read, then the last summary, and reads again only when it is stale', async () => {
    let now = 0, reads = 0;
    const s = createRedSummaries({ now: () => now, freshMs: 60_000 });
    let release: (l: RedList) => void = () => {};
    const read = () => { reads++; return new Promise<RedList>((done) => { release = done; }); };
    expect(s.peek('u', read)).toBeUndefined();
    expect(reads).toBe(0); // the read starts after the answer
    expect(s.peek('u', read)).toBeUndefined();
    await tick();
    expect(reads).toBe(1);
    release(listOf('t1', 2));
    await tick();
    expect(s.peek('u', read)).toEqual({ count: 2, critical: 2, at: 't1' });
    expect(reads).toBe(1);
    now = 60_000;
    expect(s.peek('u', read)).toEqual({ count: 2, critical: 2, at: 't1' });
    await tick();
    expect(reads).toBe(2);
    release(listOf('t2', 0));
    await tick();
    expect(s.peek('u', read)).toEqual({ count: 0, critical: 0, at: 't2' });
    expect(s.peek('other', read)).toBeUndefined();
  });

  it('keeps the summary before when a read fails, and keeps the list GET /api/red read', async () => {
    let now = 0;
    const s = createRedSummaries({ now: () => now, freshMs: 1000 });
    s.keep('u', listOf('t1', 1));
    now = 5000;
    expect(s.peek('u', () => Promise.reject(new Error('store gone')))).toEqual({ count: 1, critical: 1, at: 't1' });
    await tick();
    expect(s.peek('u', () => new Promise(() => {}))).toEqual({ count: 1, critical: 1, at: 't1' });
  });
});
