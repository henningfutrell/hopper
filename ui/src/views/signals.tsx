// The Signals in the waiting room (issue #3164 part 7, design.md "Signals: the UI"): under the room, each Signal — the
// durable intake record of a work trigger — newest first, with its source, trust, hot or wait tag, entity links and the
// jobs it made; a link reads only the Signals that name it. Above them, the groups of related Signals (Signal
// correlation): each shared link, its Signals, and Join in the room, which joins the group's jobs in the room into one,
// as a person's join (part 5). Read only; the join is the one act, an operator's.
import { Combine, Radio } from 'lucide-react';
import { useCallback, useState } from 'react';
import { Empty, Panel } from '@/components/panel';
import { Pager, usePaged } from '@/components/pager';
import { Button } from '@/components/ui/button';
import { usePoll } from '@/hooks/use-poll';
import { get } from '@/lib/api';
import { cn } from '@/lib/utils';
import { ago } from '@/model/format';
import { groupRows, linkParam, linkText, TRUST_LABEL, type GroupRow } from '@/model/signals';
import { act } from '@/store';
import type { IntakeSignal, SignalGroup, SignalLink } from '../../../src/domain/signals.ts';
import type { RoomEntry } from '../../../src/domain/waiting-room.ts';

interface SignalsView { signals: IntakeSignal[]; groups: SignalGroup[] }

const TRUST_CLS: Record<IntakeSignal['trust'], string> = {
  trusted: 'border-ok/50 text-ok', approved: 'border-ok/50 text-ok', pending: 'border-warn/50 text-warn', unjudged: 'text-muted-foreground', declined: 'border-bad/50 text-bad',
};

function LinkChip({ l, onPick }: { l: SignalLink; onPick: (l: SignalLink) => void }) {
  return (
    <button type="button" data-signal-link className="rounded border px-1 font-mono hover:bg-muted" title="Show only the Signals that name this" onClick={() => onPick(l)}>
      {linkText(l)}
    </button>
  );
}

function SignalLine({ s, now, onPick }: { s: IntakeSignal; now: number; onPick: (l: SignalLink) => void }) {
  return (
    <li data-signal={s.id} className="space-y-0.5 px-3 py-1.5">
      <span className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
        {s.url ? <a href={s.url} target="_blank" rel="noopener noreferrer" className="font-medium hover:underline">{s.summary}</a> : <span className="font-medium">{s.summary}</span>}
        <span className={cn('rounded border px-1', TRUST_CLS[s.trust])}>{TRUST_LABEL[s.trust]}</span>
        {s.hot && <span className="rounded border border-warn/50 px-1 text-warn">hot</span>}
        {s.wait && <span className="rounded border px-1">wait</span>}
      </span>
      <span className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-muted-foreground">
        <span>{s.sourceType} · {s.source}</span>
        <span>priority {s.priority}</span>
        {s.provenance.author && <span>by {s.provenance.author}</span>}
        <span title={s.receivedAt}>{ago(s.receivedAt, now)}</span>
        {s.links.map((l) => <LinkChip key={linkParam(l)} l={l} onPick={onPick} />)}
        {s.jobIds.map((id) => <a key={id} href={`#job/${id}`} className="font-mono hover:underline">job {id.slice(0, 8)}</a>)}
      </span>
    </li>
  );
}

function Group({ g, canOperate, onPick, onJoin }: { g: GroupRow; canOperate: boolean; onPick: (l: SignalLink) => void; onJoin: (g: GroupRow) => void }) {
  return (
    <li data-signal-group={linkParam(g.link)} className="flex flex-wrap items-center gap-x-2 gap-y-0.5 px-3 py-1.5">
      <span className="font-medium">Related:</span>
      <LinkChip l={g.link} onPick={onPick} />
      <span className="text-muted-foreground">{g.signals.length} Signals · {g.roomJobIds.length} in the room</span>
      <span className="min-w-0 flex-1 truncate text-muted-foreground">{g.signals.map((s) => s.summary).join(' · ')}</span>
      {canOperate && g.join && (
        <Button size="xs" variant="outline" title="The other jobs of this group join the first one: they wait here held until it is done or a person unjoins them" onClick={() => onJoin(g)}><Combine />Join in the room</Button>
      )}
    </li>
  );
}

/** The Signals panel. `room`: the waiting room's jobs, in the room order; `onJoined`: read the room again after a join. */
export function Signals({ room, canOperate, now, onJoined }: { room: readonly RoomEntry[]; canOperate: boolean; now: number; onJoined: () => void }) {
  const [view, setView] = useState<SignalsView | null>(null);
  const [link, setLink] = useState<SignalLink | null>(null);
  const load = useCallback(() => get<SignalsView>(`/api/waiting-room/signals?limit=100${link ? `&link=${encodeURIComponent(linkParam(link))}` : ''}`)
    .then((v) => { if (Array.isArray(v?.signals)) setView({ signals: v.signals, groups: Array.isArray(v.groups) ? v.groups : [] }); }), [link]);
  usePoll(load, 10_000);
  const signals = view?.signals ?? [];
  const groups = groupRows(signals, view?.groups ?? [], room);
  // Issue #3504: 10 to a page, so the waiting room's jobs stay the page's first thing.
  const page = usePaged(signals, 10, link ? linkParam(link) : '');
  const onJoin = (g: GroupRow) => {
    if (g.join) void act('/ui/api/waiting-room/join', { ...g.join, reason: `related: ${linkText(g.link)}` }, `Joined ${g.join.jobIds.length}`).then((ok) => { if (ok) onJoined(); });
  };
  return (
    <Panel title="Signals" icon={Radio} count={signals.length ? String(signals.length) : ''} bodyClassName="p-0 text-xs">
      <div data-signals>
        <p className="border-b px-3 py-2 text-muted-foreground">
          Each Signal is one work trigger the hopper took in: an issue, a merge request, a signed webhook&apos;s delivery or a direct job. Signals that name the same
          pull request, issue, thread or incident are related. Pick a link to see only the Signals that name it.
        </p>
        {link && (
          <div className="flex items-center gap-2 border-b px-3 py-2">
            <span>Only the Signals that name <span className="font-mono">{linkText(link)}</span></span>
            <Button size="xs" variant="ghost" onClick={() => setLink(null)}>Show all</Button>
          </div>
        )}
        {groups.length > 0 && <ul data-signal-groups className="divide-y border-b">{groups.map((g) => <Group key={linkParam(g.link)} g={g} canOperate={canOperate} onPick={setLink} onJoin={onJoin} />)}</ul>}
        {view === null && <p className="px-3 py-2 text-muted-foreground">Loading…</p>}
        {view !== null && signals.length === 0 && <div className="p-3"><Empty>{link ? 'No Signal names this link.' : 'No Signal yet.'}</Empty></div>}
        {signals.length > 0 && <ul className="divide-y">{page.shown.map((s) => <SignalLine key={s.id} s={s} now={now} onPick={setLink} />)}</ul>}
        <Pager p={page} onPage={page.setPage} className="border-t px-3 py-2" />
      </div>
    </Panel>
  );
}
