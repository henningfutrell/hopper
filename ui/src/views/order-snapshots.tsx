// The room's ordering snapshots (issue #3374 part 2, design.md "Ordering snapshots"): the waiting room's order as a kept,
// versioned record. The job page shows the job's place now and the reasons for it, and each snapshot that moved it; the
// waiting room shows the history, each snapshot's cause and change, and opens one; the room's rows and the Queue order
// view's cards show each job's place from the newest snapshot (`useRoomPlaces`). Read only. Issue #3504: the history
// starts folded, so the jobs that wait stay in view, and shows 10 snapshots to a page.
import { History, ListOrdered } from 'lucide-react';
import { useCallback, useState } from 'react';
import { Empty, Panel } from '@/components/panel';
import { Pager, usePaged } from '@/components/pager';
import { Button } from '@/components/ui/button';
import { useNow } from '@/hooks/use-now';
import { usePoll } from '@/hooks/use-poll';
import { get } from '@/lib/api';
import { ago } from '@/model/format';
import { causeText, movedText, placeChanges, placeLine, placesOf, reasonsText } from '@/model/order-snapshots';
import type { JobPlaceAt, OrderPlace, OrderSnapshot, OrderSnapshotHead } from '../../../src/domain/room-order.ts';

/** The newest snapshot, read every 10 s: each job's place by its id, and how many jobs the room held. */
export function useRoomPlaces(): { places: ReadonlyMap<string, OrderPlace>; of: number } {
  const [latest, setLatest] = useState<OrderSnapshot | null>(null);
  const load = useCallback(() => get<{ snapshot: OrderSnapshot }>('/api/waiting-room/order-snapshots/latest').then((r) => { if (Array.isArray(r?.snapshot?.jobs)) setLatest(r.snapshot); }, () => {}), []);
  usePoll(load, 10_000);
  return { places: placesOf(latest), of: latest?.jobs.length ?? 0 };
}

/** One job's place for a row or a card: "place 3", its reasons and move as a tooltip; `full`, the reasons written out. */
export function PlaceTag({ place, of, full }: { place: OrderPlace | undefined; of: number; full?: boolean }) {
  if (!place) return null;
  const moved = movedText(place);
  return (
    <span data-slot="room-place" data-place={place.position} title={placeLine(place, of)} className="text-muted-foreground">
      <span className="rounded border px-1">room place {place.position}{moved ? ` · ${moved}` : ''}</span>{full && ` because ${reasonsText(place)}`}
    </span>
  );
}

/** The jobs of one snapshot, in its order. */
function SnapshotJobs({ snapshot }: { snapshot: OrderSnapshot }) {
  if (!snapshot.jobs.length) return <Empty>The room was empty.</Empty>;
  return (
    <ol data-slot="order-snapshot-jobs" className="space-y-1">
      {snapshot.jobs.map((p) => (
        <li key={p.jobId} data-order-job={p.jobId} className="flex gap-2">
          <span className="w-6 shrink-0 text-right font-mono">{p.position}</span>
          <span className="min-w-0 flex-1">
            <a href={`#job/${p.jobId}`} className="font-medium hover:underline">{p.title ?? p.jobId.slice(0, 8)}</a>
            {p.repo && <span className="ml-2 font-mono text-muted-foreground">{p.repo}{p.number !== undefined ? `#${p.number}` : ''}</span>}
            {movedText(p) && <span className="ml-2 text-muted-foreground">{movedText(p)}</span>}
            <span className="block text-muted-foreground">{reasonsText(p)}</span>
          </span>
        </li>
      ))}
    </ol>
  );
}

/** How many snapshots a page of the history shows. */
export const SNAPSHOTS_PER_PAGE = 10;

/** The history of the room order, newest first: each snapshot's cause and change; View opens its jobs. */
export function OrderHistory() {
  const now = useNow();
  const [heads, setHeads] = useState<OrderSnapshotHead[] | null>(null);
  const [open, setOpen] = useState<OrderSnapshot | null>(null);
  const load = useCallback(() => get<{ snapshots: OrderSnapshotHead[] }>('/api/waiting-room/order-snapshots?limit=20').then((r) => { if (Array.isArray(r?.snapshots)) setHeads(r.snapshots); }), []);
  usePoll(load, 15_000);
  const view = (version: number) => void get<{ snapshot: OrderSnapshot }>(`/api/waiting-room/order-snapshots/${version}`).then((r) => setOpen(r.snapshot), () => {});
  const page = usePaged(heads ?? [], SNAPSHOTS_PER_PAGE);
  if (!heads?.length) return null;
  return (
    <Panel title="Room order history" icon={History} count={heads.length} fold="room-order-history" foldedFirst summary={`newest ${ago(heads[0]!.at, now)}`} bodyClassName="space-y-2 text-xs">
      <p className="text-muted-foreground">A new snapshot of the room order is kept only when what orders the room changed.</p>
      <ul data-slot="order-history" className="divide-y">
        {page.shown.map((h) => (
          <li key={h.version} data-order-version={h.version} className="py-1.5">
            <div className="flex flex-wrap items-center gap-2">
              <span className="font-mono">v{h.version}</span>
              <span title={h.at}>{ago(h.at, now)}</span>
              <span className="text-muted-foreground">{h.jobs} {h.jobs === 1 ? 'job' : 'jobs'} · by {causeText(h.cause)}</span>
              <Button size="xs" variant="ghost" className="ml-auto" onClick={() => (open?.version === h.version ? setOpen(null) : view(h.version))}>{open?.version === h.version ? 'Close' : 'View'}</Button>
            </div>
            <div className="text-muted-foreground">{h.changed.join(' · ')}</div>
            {open?.version === h.version && <div className="mt-2"><SnapshotJobs snapshot={open} /></div>}
          </li>
        ))}
      </ul>
      <Pager p={page} onPage={page.setPage} className="border-t pt-2" />
    </Panel>
  );
}

/** A job's place in the waiting room: now, with the reasons, and each snapshot that moved it. None while it never was there. */
export function JobPlace({ jobId }: { jobId: string }) {
  const now = useNow();
  const [read, setRead] = useState<{ snapshots: OrderSnapshotHead[]; places: JobPlaceAt[] } | null>(null);
  const load = useCallback(() => get<{ snapshots: OrderSnapshotHead[]; places: JobPlaceAt[] }>(`/api/waiting-room/order-snapshots?jobId=${encodeURIComponent(jobId)}&limit=50`)
    .then((r) => { if (Array.isArray(r?.places)) setRead(r); }), [jobId]);
  usePoll(load, 15_000);
  const changes = placeChanges(read?.places ?? []);
  if (!read || !changes.length) return null;
  const current = read.places[0]?.place;
  const of = read.snapshots[0]?.jobs ?? 0;
  return (
    <Panel title="Place in the waiting room" icon={ListOrdered} bodyClassName="space-y-2 text-xs">
      <p data-slot="job-place">{current ? placeLine(current, of) : 'Not in the waiting room now.'}</p>
      <ul data-slot="job-place-history" className="divide-y">
        {changes.map((c) => (
          <li key={c.version} data-order-version={c.version} className="py-1">
            <span className="font-mono">v{c.version}</span> <span title={c.at}>{ago(c.at, now)}</span>{' · '}
            {c.place ? <>place {c.place.position}{movedText(c.place) ? ` (${movedText(c.place)})` : ''}</> : 'left the room'}
            <span className="text-muted-foreground"> · by {causeText(c.cause)}: {c.changed.join(' · ')}</span>
          </li>
        ))}
      </ul>
    </Panel>
  );
}
