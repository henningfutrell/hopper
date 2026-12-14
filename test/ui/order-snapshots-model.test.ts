// Issue #3374 part 2: the room's ordering snapshots in words — how a job moved, what made a snapshot, and the snapshots in
// which a job's place changed.
import { describe, expect, it } from 'vitest';
import { causeText, movedText, placeChanges, placeLine } from '../../ui/src/model/order-snapshots.ts';
import type { JobPlaceAt, OrderPlace } from '../../src/domain/room-order.ts';

const place = (position: number, o: Partial<OrderPlace> = {}): OrderPlace => ({ jobId: 'j1', position, priority: 50, kind: 'default', reasons: [{ code: 'age', text: 'queued early' }], ...o });
const at = (version: number, p?: OrderPlace): JobPlaceAt => ({ version, at: `2026-12-14T10:0${version}:00.000Z`, ...(p ? { place: p } : {}), changed: [] });

describe('ordering snapshots in words (issue #3374 part 2)', () => {
  it('says how a job moved, and what made a snapshot', () => {
    expect([movedText(place(1)), movedText(place(1, { from: 3 })), movedText(place(3, { from: 1 })), movedText(place(2, { from: 2 }))]).toEqual(['new in the room', 'up from 3', 'down from 1', '']);
    expect([causeText(undefined), causeText({ event: 'job.queued' }), causeText({ event: 'waiting_room.ordered', by: 'alice' })]).toEqual(['a change with no event', 'job.queued', 'waiting_room.ordered by alice']);
    expect(placeLine(place(2), 5)).toBe('place 2 of 5 because queued early');
  });

  it('keeps the snapshots where the job\'s place changed, it entered or left, or its own context changed', () => {
    const places = [at(5), at(4, place(1, { from: 2 })), at(3, place(2, { from: 2, changed: true })), at(2, place(2, { from: 2 })), at(1, place(2))];
    expect(placeChanges(places).map((p) => p.version)).toEqual([5, 4, 3, 1]);
    expect(placeChanges([at(2), at(1)])).toEqual([]);
  });
});
