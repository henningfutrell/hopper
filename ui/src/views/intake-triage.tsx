// The triage view on a source's request cards in Intake (issue #3176 part 21, design.md "Read-only triage"): Triage asks the
// hopper's tool-less step to summarize and rank the cards with no triage of their text as it is now (POST /ui/api/triage);
// the view lists the ranked answers (GET /api/triage), the most urgent first, each with its summary, what the step left
// out, and why that rank; a failed step last, with Try again. Read only: no job starts, nothing is approved or declined,
// nothing is written to GitHub, and each card waits for a person as before. Shown only when the source has request cards.
import { ExternalLink, ListOrdered, Loader2, RotateCcw } from 'lucide-react';
import { useEffect, useState } from 'react';
import { GhLink } from '@/components/job';
import { Button } from '@/components/ui/button';
import { get } from '@/lib/api';
import { cn } from '@/lib/utils';
import { isTriageView, rankText, requestCardsOf, untriaged, type TriageEntry, type TriageView } from '@/model/triage';
import { actFor } from '@/store';
import { useCanOperate } from '@/store/selectors';
import type { IntakeOutcome } from '../../../src/domain/intake.ts';

/** How often the view reads again while cards wait for the step. */
export const TRIAGE_POLL_MS = 3_000;

/** The source's triage as the daemon answers it now, or nothing when it could not read it: the view keeps what it read before. */
const readTriage = (source: string): Promise<TriageView | undefined> =>
  get<unknown>(`/api/triage?source=${encodeURIComponent(source)}`).then((v) => (isTriageView(v) ? v : undefined), () => undefined);

const RANK_CLASS: Record<string, string> = { Critical: 'bg-destructive text-background', High: 'bg-warn text-background', Failed: 'bg-muted text-destructive' };

function Entry({ e, retry }: { e: TriageEntry; retry?: () => void }) {
  const rank = rankText(e);
  return (
    <li data-triage-entry={e.key} data-triage-rank={e.rank ?? 'failed'} className="space-y-0.5 border-t pt-1.5 first:border-t-0 first:pt-0">
      <div className="flex flex-wrap items-center gap-x-2">
        <span className={cn('rounded px-1.5 text-[11px] font-semibold', RANK_CLASS[rank] ?? 'bg-muted text-foreground')}>{rank}</span>
        <GhLink url={e.key}><span>{e.title}</span><ExternalLink className="size-3 opacity-60" aria-hidden /></GhLink>
        {retry && <Button size="xs" variant="outline" title="Runs the tool-less step for this card again" onClick={retry}><RotateCcw />Try again</Button>}
      </div>
      {e.error !== undefined
        ? <p data-triage-error className="text-destructive">The step failed: {e.error}</p>
        : <>
          <p data-triage-summary className="break-words">{e.summary}</p>
          {e.reason && <p data-triage-reason className="text-muted-foreground">Why {rank.toLowerCase()}: {e.reason}</p>}
          {(e.flags?.length ?? 0) > 0 && <p data-triage-flags className="text-warn">Left out of the summary: {e.flags!.join(' · ')}</p>}
        </>}
    </li>
  );
}

export function IntakeTriage({ source, items }: { source: string; items: readonly IntakeOutcome[] }) {
  const canOperate = useCanOperate();
  const cards = requestCardsOf(items);
  const cardsKey = cards.map((c) => `${c.key} ${c.hash}`).join('\n');
  const [view, setView] = useState<TriageView>({ entries: [], queued: 0 });
  // Read when shown and when the cards change (a card approved, declined or edited leaves the view), and again and again
  // while cards wait for the step.
  useEffect(() => {
    let live = true;
    const read = () => void readTriage(source).then((v) => { if (live && v) setView(v); });
    read();
    const timer = view.queued > 0 ? setInterval(read, TRIAGE_POLL_MS) : undefined;
    return () => { live = false; clearInterval(timer); };
  }, [source, cardsKey, view.queued]);
  if (cards.length === 0) return null;
  const open = untriaged(cards, view.entries);
  const ask = async (keys?: string[]) => {
    const r = await actFor('/ui/api/triage', { source, ...(keys ? { keys } : {}) }, 'Triage asked: the summaries show here when the step answers');
    if (r.ok) { const v = await readTriage(source); if (v) setView(v); }
  };
  return (
    <section data-intake-triage={source} className="space-y-2 rounded border p-2">
      <div className="flex flex-wrap items-center gap-2">
        <h3 className="flex items-center gap-1.5 font-medium"><ListOrdered className="size-3.5 text-muted-foreground" aria-hidden />Triage of the requests</h3>
        {view.queued > 0 && <span data-triage-queued className="inline-flex items-center gap-1 text-muted-foreground"><Loader2 className="size-3 animate-spin motion-reduce:animate-none" />{view.queued} waiting for the step</span>}
        {canOperate && open.length > 0 && view.queued === 0 && (
          <Button size="xs" variant="outline" title="A step with no tools summarizes and ranks each request. No job starts, and nothing is approved or written to GitHub"
            onClick={() => void ask(open.length === cards.length ? undefined : open.slice(0, 50))}>
            <ListOrdered />Triage {open.length} {open.length === 1 ? 'request' : 'requests'}
          </Button>
        )}
      </div>
      <p className="text-muted-foreground">
        Read only. A step with no tools reads each request and gives a summary and a rank, the most urgent first. It starts no job and approves nothing: each request waits for you as before.
      </p>
      {view.entries.length > 0 && (
        <ol className="space-y-1.5">
          {view.entries.map((e) => <Entry key={e.key} e={e} retry={canOperate && e.error !== undefined && view.queued === 0 ? () => void ask([e.key]) : undefined} />)}
        </ol>
      )}
    </section>
  );
}
