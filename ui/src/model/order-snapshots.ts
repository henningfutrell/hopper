// The room's ordering snapshots in words (issue #3374 part 2, design.md "Ordering snapshots"): a job's place and the reasons
// for it, how it moved since the snapshot before, and what made a snapshot. Pure.
import type { JobPlaceAt, OrderCause, OrderPlace, OrderSnapshot } from '../../../src/domain/room-order.ts';

/** The reasons for a place, joined: "placed 1 in the room order; priority 50: …". */
export const reasonsText = (p: Pick<OrderPlace, 'reasons'>): string => p.reasons.map((r) => r.text).join('; ');

/** How a job moved since the snapshot before: "new in the room", "up from 5", "down from 2", or nothing. */
export function movedText(p: Pick<OrderPlace, 'position' | 'from'>): string {
  if (p.from === undefined) return 'new in the room';
  if (p.from === p.position) return '';
  return p.from > p.position ? `up from ${p.from}` : `down from ${p.from}`;
}

/** What made a snapshot: its event, and who did it when the event names a person. */
export const causeText = (c: OrderCause | undefined): string => (c ? `${c.event}${c.by ? ` by ${c.by}` : ''}` : 'a change with no event');

/** Each job's place in a snapshot, by job id. */
export const placesOf = (s: OrderSnapshot | null | undefined): ReadonlyMap<string, OrderPlace> => new Map((s?.jobs ?? []).map((p) => [p.jobId, p]));

/** "Place 3 of 7 because …": one job's place in a snapshot of `of` jobs. */
export const placeLine = (p: OrderPlace, of: number): string => `place ${p.position} of ${of} because ${reasonsText(p)}`;

/**
 * The snapshots in which a job's place changed, newest first: its place differs from the next older one's, or it entered or
 * left the room. The oldest one it is in is kept too.
 */
export function placeChanges(places: readonly JobPlaceAt[]): JobPlaceAt[] {
  return places.filter((p, i) => {
    const older = places[i + 1];
    if (!older) return p.place !== undefined;
    return (p.place?.position ?? null) !== (older.place?.position ?? null) || (p.place?.changed ?? false);
  });
}
