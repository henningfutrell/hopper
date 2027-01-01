// The waiting room (issue #3025, design.md "The waiting room"): the hopper's pre-queue, a tab of Jobs beside Queue order
// (#jobs/waiting-room; #waiting-room opens it) — not Parked, not Failures, not Intake, and counted under none of them. A compact list of every waiting job not yet accepted, one row each: the reason it waits
// (a person's hold, the wait tag, flagged for a person, blocked on #N, the default hold, or the queue gate's review), ready
// or blocked, its priority and its priority level, and what it waits on. Filters by source, repository, reason, ready or blocked, priority level and high priority;
// the room order (Up, Down, Top) and a view of the dependent chains; Release and Hold on a row, and on the rows ticked,
// with Reject. Release accepts a job onto the active queue; Hold keeps it here until a person releases it. The waiting room
// watcher (issue #3026 part 3, views/room-watcher.tsx): each row's newest act and its trail, and the room log under the room.
// A person's join (issue #3164 part 5): the rows ticked after the first join the first, in the room order, so related
// triggers are one work item; a joined row names the job it joined and has Unjoin. The Signals (part 7, views/signals.tsx):
// each work trigger and the groups of related ones, under the room. The room order's snapshots (issue #3374 part 2,
// views/order-snapshots.tsx): each row's place and the reasons for it, and the history under the room.
import { ArrowUp, ArrowUpToLine, ArrowDown, Check, Combine, Hourglass, Pause, Settings2, Split, X } from 'lucide-react';
import { useCallback, useState } from 'react';
import { toast } from 'sonner';
import { Confirm } from '@/components/confirm';
import { HighTag } from '@/components/priority';
import { Empty, Panel } from '@/components/panel';
import { Button } from '@/components/ui/button';
import { useNow } from '@/hooks/use-now';
import { usePoll } from '@/hooks/use-poll';
import { get } from '@/lib/api';
import { cn } from '@/lib/utils';
import { ago } from '@/model/format';
import { isHighJob } from '@/model/priority';
import { NO_FILTER, ROOM_KIND_LABEL, chainsOf, filterRoom, movedInRoom, optionsOf, type ChainRow, type RoomFilter, type RoomKind, type RoomState } from '@/model/waiting-room';
import { act, useHopper } from '@/store';
import { useCanAdmin, useCanOperate } from '@/store/selectors';
import { Filter } from '@/views/jobs-filters';
import { RoomLog, RowWatcher, type AnswerAct } from '@/views/room-watcher';
import { Signals } from '@/views/signals';
import { OrderHistory, PlaceTag, useRoomPlaces } from '@/views/order-snapshots';
import type { OrderPlace } from '../../../src/domain/room-order.ts';
import { actsOfJob } from '@/model/room-watcher';
import type { RoomWatcherView } from '../../../src/domain/room-watcher.ts';
import type { RoomEntry, WaitingRoomView } from '../../../src/domain/waiting-room.ts';

const KIND_CLS: Record<RoomKind, string> = {
  held: 'border-foreground/30', 'wait-tag': 'border-warn/50 text-warn', flagged: 'border-bad/50 text-bad', blocked: 'border-bad/40 text-bad',
  default: 'text-muted-foreground', review: 'text-muted-foreground',
};
const STATES: readonly RoomState[] = ['ready', 'blocked'];

/** One row: tick, title, repository and number, the reason, priority, age, and the row's acts. */
function Row({ r, chains, ticked, onTick, canOperate, now, onMove, onAct, joinedTo, watcher, place }: {
  r: ChainRow; place: { at?: OrderPlace; of: number }; chains: boolean; ticked: boolean; onTick: () => void; canOperate: boolean; now: number;
  onMove: (to: 'up' | 'down' | 'top') => void; onAct: (verb: 'release' | 'hold' | 'unjoin', ids: string[]) => void; joinedTo?: string;
  watcher: { acts: RoomWatcherView['acts']; open: boolean; onToggle: () => void; onAnswer: AnswerAct };
}) {
  const j = r.job;
  const high = useHopper((s) => isHighJob(j, s.highPriority));
  return (
    <li data-room-job={j.jobId} data-room-kind={j.kind} data-room-ready={j.ready} className="flex flex-wrap items-center gap-x-3 gap-y-1 px-3 py-1.5 text-xs">
      {canOperate && <input type="checkbox" aria-label={`Select ${j.title ?? j.jobId}`} checked={ticked} onChange={onTick} />}
      <span className="min-w-0 flex-1" style={chains ? { paddingLeft: `${r.depth * 1.25}rem` } : undefined}>
        {chains && r.depth > 0 && <span className="text-muted-foreground">↳ </span>}
        <a href={`#job/${j.jobId}`} className="font-medium hover:underline">{j.title ?? j.jobId.slice(0, 8)}</a>
        {j.repo && <a href={j.url} target="_blank" rel="noopener noreferrer" className="ml-2 font-mono text-muted-foreground hover:underline">{j.repo}{j.number !== undefined ? `#${j.number}` : ''}</a>}
        {high && <HighTag priority={j.priority} className="ml-2" />}
        {place.at && <span className="ml-2"><PlaceTag place={place.at} of={place.of} /></span>}
        <span className="block truncate text-muted-foreground" title={j.reason}>
          <span data-room-reason className={cn('mr-1 rounded border px-1', KIND_CLS[j.kind])}>{ROOM_KIND_LABEL[j.kind]}{j.on.length ? `: ${j.on.join(', ')}` : ''}</span>
          {j.ready ? 'ready' : 'not ready'} · priority {j.priority}{j.level ? ` (${j.level})` : ''} · <span title={j.queuedAt}>queued {ago(j.queuedAt, now)}</span>
          {j.source ? ` · ${j.source}` : ''}{chains && r.after.length ? ` · after ${r.after.join(', ')}` : ''}
          {j.joinedInto && <> · <a data-room-joined href={`#job/${j.joinedInto}`} className="hover:underline">joined into {joinedTo ?? j.joinedInto.slice(0, 8)}</a></>}
        </span>
      </span>
      {canOperate && (
        <span className="flex items-center gap-1">
          {!chains && <>
            <Button size="icon-xs" variant="ghost" aria-label="Move to the top" title="Move to the top of the room order" onClick={() => onMove('top')}><ArrowUpToLine /></Button>
            <Button size="icon-xs" variant="ghost" aria-label="Move up" title="Move up in the room order" onClick={() => onMove('up')}><ArrowUp /></Button>
            <Button size="icon-xs" variant="ghost" aria-label="Move down" title="Move down in the room order" onClick={() => onMove('down')}><ArrowDown /></Button>
          </>}
          <Button size="xs" variant="outline" title={j.ready ? 'Release it onto the active queue' : 'Release it early, before what it waits on ends. This is recorded.'} onClick={() => onAct('release', [j.jobId])}><Check />Release</Button>
          {j.kind !== 'held' && <Button size="xs" variant="ghost" title="Hold it here until a person releases it" onClick={() => onAct('hold', [j.jobId])}><Pause />Hold</Button>}
          {j.joinedInto && <Button size="xs" variant="ghost" title="End the join: it waits here again as a job of its own" onClick={() => onAct('unjoin', [j.jobId])}><Split />Unjoin</Button>}
        </span>
      )}
      <RowWatcher j={j} trail={actsOfJob(watcher.acts, j.jobId)} open={watcher.open} onToggle={watcher.onToggle} now={now} canOperate={canOperate} onAnswer={watcher.onAnswer} />
    </li>
  );
}

/** The acts on the rows ticked: Release, Hold, Join into the first (two or more), Reject. */
function Bulk({ ids, onAct, onJoin, onReject, onClear }: { ids: string[]; onAct: (verb: 'release' | 'hold', ids: string[]) => void; onJoin: (ids: string[]) => void; onReject: (ids: string[]) => void; onClear: () => void }) {
  return (
    <div data-room-bulk className="flex flex-wrap items-center gap-2 border-b px-3 py-2 text-xs">
      <span className="font-medium">{ids.length} selected</span>
      <Button size="xs" variant="outline" onClick={() => onAct('release', ids)}><Check />Release</Button>
      <Button size="xs" variant="outline" onClick={() => onAct('hold', ids)}><Pause />Hold</Button>
      {ids.length > 1 && <Button size="xs" variant="outline" title="Related work: the other jobs join the first one in the room order, and wait here held until it is done or a person unjoins them" onClick={() => onJoin(ids)}><Combine />Join into the first</Button>}
      <Confirm title={`Reject ${ids.length} job${ids.length === 1 ? '' : 's'}?`} description="Each job ends rejected. It is kept, and it never runs. Its issue is left as it is." action="Reject" onConfirm={() => onReject(ids)}>
        <Button size="xs" variant="outline"><X />Reject</Button>
      </Confirm>
      <Button size="xs" variant="ghost" onClick={onClear}>Clear</Button>
    </div>
  );
}

export function WaitingRoom() {
  const [view, setView] = useState<WaitingRoomView | null>(null);
  const [filter, setFilter] = useState<RoomFilter>(NO_FILTER);
  const [chains, setChains] = useState(false);
  const [ticked, setTicked] = useState<ReadonlySet<string>>(new Set());
  const canOperate = useCanOperate();
  const canAdmin = useCanAdmin();
  const highPriority = useHopper((s) => s.highPriority);
  const now = useNow();
  const [watcher, setWatcher] = useState<RoomWatcherView | null>(null);
  const [trails, setTrails] = useState<ReadonlySet<string>>(new Set());
  const order = useRoomPlaces();
  const load = useCallback(() => Promise.all([
    get<WaitingRoomView>('/api/waiting-room').then((v) => { if (Array.isArray(v?.jobs)) setView(v); }),
    get<RoomWatcherView>('/api/waiting-room/watcher?limit=200').then((v) => { if (Array.isArray(v?.acts)) setWatcher({ ...v, runs: Array.isArray(v.runs) ? v.runs : [] }); }, () => {}),
  ]), []);
  usePoll(load, 5000);
  const jobs: RoomEntry[] = view?.jobs ?? [];
  const shown = filterRoom(jobs, filter, highPriority);
  const rows: ChainRow[] = chains ? chainsOf(shown) : shown.map((job) => ({ job, depth: 0, after: [] }));
  const selected = shown.map((j) => j.jobId).filter((id) => ticked.has(id));
  const done = async (ok: boolean) => { if (ok) { setTicked(new Set()); await load().catch(() => {}); } };
  const onAct = (verb: 'release' | 'hold' | 'unjoin', ids: string[]) => void act(`/ui/api/waiting-room/${verb}`, { jobIds: ids }, verb === 'release' ? `Released ${ids.length}` : verb === 'hold' ? `Held ${ids.length}` : `Unjoined ${ids.length}`).then(done);
  const onJoin = ([into, ...ids]: string[]) => void act('/ui/api/waiting-room/join', { jobIds: ids, into }, `Joined ${ids.length}`).then(done);
  const titleOf = (id: string) => jobs.find((j) => j.jobId === id)?.title;
  const onReject = async (ids: string[]) => {
    let ok = true;
    for (const id of ids) ok = (await act(`/ui/api/jobs/${id}/reject`, {})) && ok;
    if (ok) toast.success(`Rejected ${ids.length}`);
    await done(true);
  };
  const onMove = (id: string, to: 'up' | 'down' | 'top') => void act('/ui/api/waiting-room/order', { jobIds: movedInRoom(jobs.map((j) => j.jobId), id, to) }).then(done);
  const onAnswer: AnswerAct = (id, how) => void act(`/ui/api/waiting-room/watcher/acts/${encodeURIComponent(id)}/${how}`, {}, how === 'confirm' ? 'Act confirmed' : 'Act undone').then((ok) => { if (ok) void load().catch(() => {}); });
  const toggleTrail = (id: string) => setTrails((t) => { const n = new Set(t); if (n.has(id)) n.delete(id); else n.add(id); return n; });
  const tick = (id: string) => setTicked((t) => { const n = new Set(t); if (n.has(id)) n.delete(id); else n.add(id); return n; });
  const ready = jobs.filter((j) => j.ready).length;
  return (
    <div data-waiting-room className="space-y-4">
      <p className="text-sm text-muted-foreground">
        New jobs wait here before they take a lane. Release a job to send it onto the active queue. A job tagged <code>hopper:hot</code> goes on at once;
        a job tagged <code>hopper:wait</code> stays here. A job whose issue says <code>Depends on #N</code>, or whose plan task is blocked by #N, stays blocked until #N closes or its pull request merges.
        {canAdmin && <> <a href="#settings/waiting-room" className="underline"><Settings2 className="inline size-3" /> Set up the waiting room</a></>}
      </p>
      <Panel title="Waiting room" icon={Hourglass} count={jobs.length ? `${ready} ready · ${jobs.length - ready} blocked` : ''} bodyClassName="p-0 text-xs">
        <div data-room-filters className="flex flex-wrap items-center gap-3 border-b px-3 py-2">
          <Filter slot="room-filter-source" label="Source" value={filter.source || null} choices={optionsOf(jobs, 'source')} name={(v) => v} onPick={(v) => setFilter({ ...filter, source: v ?? '' })} />
          <Filter slot="room-filter-repo" label="Repository" value={filter.repo || null} choices={optionsOf(jobs, 'repo')} name={(v) => v} onPick={(v) => setFilter({ ...filter, repo: v ?? '' })} />
          <Filter slot="room-filter-kind" label="Reason" value={filter.kind || null} choices={Object.keys(ROOM_KIND_LABEL) as RoomKind[]} name={(v) => ROOM_KIND_LABEL[v]} onPick={(v) => setFilter({ ...filter, kind: v ?? '' })} />
          <Filter slot="room-filter-state" label="State" value={filter.state === 'all' ? null : filter.state} choices={STATES} name={(v) => v} onPick={(v) => setFilter({ ...filter, state: v ?? 'all' })} />
          <Filter slot="room-filter-level" label="Level" value={filter.level || null} choices={optionsOf(jobs, 'level')} name={(v) => v} onPick={(v) => setFilter({ ...filter, level: v ?? '' })} />
          <label className="flex items-center gap-1"><input type="checkbox" data-slot="room-filter-high" checked={filter.high} onChange={(e) => setFilter({ ...filter, high: e.target.checked })} />High priority only</label>
          <label className="flex items-center gap-1"><input type="checkbox" data-slot="room-chains" checked={chains} onChange={(e) => setChains(e.target.checked)} />Group dependent chains</label>
          {canOperate && shown.length > 0 && (
            <Button size="xs" variant="ghost" className="ml-auto" onClick={() => setTicked(new Set(selected.length === shown.length ? [] : shown.map((j) => j.jobId)))}>
              {selected.length === shown.length ? 'Select none' : 'Select all shown'}
            </Button>
          )}
        </div>
        {canOperate && selected.length > 0 && <Bulk ids={selected} onAct={onAct} onJoin={onJoin} onReject={(ids) => void onReject(ids)} onClear={() => setTicked(new Set())} />}
        {view === null && <p className="px-3 py-2 text-muted-foreground">Loading…</p>}
        {view !== null && jobs.length === 0 && <div className="p-3"><Empty>The waiting room is empty. New jobs wait here before they take a lane.</Empty></div>}
        {jobs.length > 0 && shown.length === 0 && <div className="p-3"><Empty>No job in the waiting room matches these filters.</Empty></div>}
        {rows.length > 0 && (
          <ul className="divide-y">
            {rows.map((r) => <Row key={r.job.jobId} r={r} chains={chains} ticked={ticked.has(r.job.jobId)} onTick={() => tick(r.job.jobId)} canOperate={canOperate} now={now} onMove={(to) => onMove(r.job.jobId, to)} onAct={onAct} joinedTo={r.job.joinedInto ? titleOf(r.job.joinedInto) : undefined} place={{ at: order.places.get(r.job.jobId), of: order.of }}
              watcher={{ acts: watcher?.acts ?? [], open: trails.has(r.job.jobId), onToggle: () => toggleTrail(r.job.jobId), onAnswer }} />)}
          </ul>
        )}
      </Panel>
      <OrderHistory />
      <Signals room={jobs} canOperate={canOperate} now={now} onJoined={() => void load().catch(() => {})} />
      {watcher && (watcher.acts.length > 0 || watcher.runs.length > 0 || (watcher.skipped?.lastDay ?? 0) > 0 || (watcher.pace?.checks ?? 0) > 0) && <RoomLog acts={watcher.acts} runs={watcher.runs} {...(watcher.skipped ? { skipped: watcher.skipped } : {})} {...(watcher.pace ? { pace: watcher.pace } : {})} jobs={jobs} now={now} canOperate={canOperate} onAnswer={onAnswer} />}
    </div>
  );
}

