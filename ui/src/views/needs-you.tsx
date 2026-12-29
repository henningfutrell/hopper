// Needs you (issue #897): the first nav entry, the one inbox of every decision that waits on a person. A row per kind —
// Intake, Access requests, Questions, Proposals, Research, Logins, Accounts, Failures, the pre-sort — with its count, a high-priority
// mark (#535), and a link to the page that is its one home; nothing is acted on here. A row may list what it counts, one line
// each (issue #927: why the hopper gave up on a pull request). Issue #3503: only the kinds with something waiting show, a
// kind with high-priority work first, as cards across the page's whole width; the empty kinds show on request, below.
import { useState } from 'react';
import { ArrowRight, BellRing, ChevronDown, ChevronRight, ChevronsUp } from 'lucide-react';
import { Empty, Panel } from '@/components/panel';
import { Button } from '@/components/ui/button';
import { needsYouSplit, needsYouTotal, type NeedsYouRow } from '@/model/needs-you';
import { useNeedsYou } from '@/store/needs-you';

function WaitingCard({ r }: { r: NeedsYouRow }) {
  return (
    <li data-needs-you={r.kind} className="min-w-0">
      <a href={r.href} className="flex h-full items-start gap-3 rounded-lg border bg-background/40 p-3 text-sm hover:bg-muted/60">
        <span data-needs-you-count className="num flex h-6 min-w-6 shrink-0 items-center justify-center rounded-full bg-foreground px-1.5 text-xs font-semibold text-background">{r.n}</span>
        <span className="min-w-0 flex-1">
          <span className="font-medium">{r.label}</span>
          {r.high > 0 && <span data-needs-you-high className="ml-2 inline-flex items-center gap-0.5 text-xs text-bad"><ChevronsUp className="size-3" aria-hidden />{r.high} high priority</span>}
          <span className="block text-xs text-muted-foreground">{r.what}</span>
          {r.details && r.details.length > 0 && (
            <span className="mt-1.5 block space-y-0.5">
              {r.details.map((d) => <span key={d} data-needs-you-detail className="block text-xs [overflow-wrap:anywhere] text-bad">{d}</span>)}
            </span>
          )}
        </span>
        <ArrowRight className="mt-1 size-4 shrink-0 text-muted-foreground" aria-hidden />
      </a>
    </li>
  );
}

function EmptyRow({ r }: { r: NeedsYouRow }) {
  return (
    <li data-needs-you={r.kind} className="min-w-0">
      <a href={r.href} className="flex items-center gap-2 rounded-md px-2 py-1.5 text-xs text-muted-foreground hover:bg-muted/60 hover:text-foreground" title={r.what}>
        <span data-needs-you-count className="num flex h-5 min-w-5 shrink-0 items-center justify-center rounded-full bg-muted px-1 text-[11px]">{r.n}</span>
        <span className="truncate">{r.label}</span>
      </a>
    </li>
  );
}

export function NeedsYou() {
  const rows = useNeedsYou();
  const total = needsYouTotal(rows);
  const { waiting, empty } = needsYouSplit(rows);
  const [showEmpty, setShowEmpty] = useState(false);
  return (
    <div className="space-y-3">
      <Panel title="Needs you" icon={BellRing} count={total.n || ''} bodyClassName="space-y-3">
        <p className="text-sm text-muted-foreground">Every decision that waits on you, by kind. Each card opens the one page where you act on it. <a href="/help/needs-you" className="underline">Help</a></p>
        {waiting.length === 0
          ? <Empty>Nothing waits on you.</Empty>
          : <ul data-slot="needs-you-waiting" className="grid gap-3 md:grid-cols-2 2xl:grid-cols-3">{waiting.map((r) => <WaitingCard key={r.kind} r={r} />)}</ul>}
        {empty.length > 0 && (
          <div className="border-t pt-2">
            <Button variant="ghost" size="xs" className="text-muted-foreground" aria-expanded={showEmpty} data-slot="needs-you-show-empty" onClick={() => setShowEmpty((v) => !v)}>
              {showEmpty ? <ChevronDown /> : <ChevronRight />}{showEmpty ? 'Hide empty categories' : `Show empty categories (${empty.length})`}
            </Button>
            {showEmpty && <ul data-slot="needs-you-empty" className="mt-1 grid gap-x-3 sm:grid-cols-2 lg:grid-cols-4 2xl:grid-cols-6">{empty.map((r) => <EmptyRow key={r.kind} r={r} />)}</ul>}
          </div>
        )}
      </Panel>
    </div>
  );
}
