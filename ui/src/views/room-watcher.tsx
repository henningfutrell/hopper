// The waiting room watcher in the waiting room (issue #3026 part 3, design.md "The waiting room watcher"): on each row, the
// newest act that names its job, with Confirm and Undo while no person answered it, and the row's whole trail on request;
// under the room, the room log — the watcher's acts and runs, newest first. Confirm applies a suggestion now; Undo reverts
// an applied act or drops a suggestion. Both are recorded.
import { Bot, Check, ScrollText, Undo2 } from 'lucide-react';
import { Empty, Panel } from '@/components/panel';
import { Pager, usePaged } from '@/components/pager';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';
import { ago } from '@/model/format';
import { actAnswers, actText, roomLog, paceText, runText, skipText } from '@/model/room-watcher';
import type { WatcherAct, WatcherPace, WatcherRunView, WatcherSkips } from '../../../src/domain/room-watcher.ts';
import type { RoomEntry } from '../../../src/domain/waiting-room.ts';

const OUTCOME_CLS: Record<WatcherAct['outcome'], string> = { applied: 'border-ok/50 text-ok', suggested: 'border-warn/50 text-warn', skipped: 'text-muted-foreground' };

export type AnswerAct = (id: string, how: 'confirm' | 'undo') => void;

/** One act: its words, its reason, when, and Confirm and Undo while it takes them. */
export function ActLine({ a, now, canOperate, onAnswer, job }: { a: WatcherAct; now: number; canOperate: boolean; onAnswer: AnswerAct; job?: string }) {
  const answers = actAnswers(a);
  return (
    <span className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
      <span className={cn('rounded border px-1', OUTCOME_CLS[a.outcome])}>{actText(a)}</span>
      {job && <span className="font-medium">{job}</span>}
      <span className="min-w-0 truncate text-muted-foreground" title={a.reason}>{a.reason}</span>
      <span className="text-muted-foreground" title={a.at}>{ago(a.at, now)} · {a.trigger}{a.event ? ` (${a.event})` : ''} · {a.level}</span>
      {canOperate && answers.confirm && <Button size="xs" variant="outline" title="Agree with this act: a suggestion is applied now. This is recorded." onClick={() => onAnswer(a.id, 'confirm')}><Check />Confirm</Button>}
      {canOperate && answers.undo && <Button size="xs" variant="ghost" title="Undo this act: an applied act is reverted, a suggestion dropped. This is recorded." onClick={() => onAnswer(a.id, 'undo')}><Undo2 />Undo</Button>}
    </span>
  );
}

/** A row's watcher part: the newest act on its job, and its trail when open. */
export function RowWatcher({ j, trail, open, onToggle, now, canOperate, onAnswer }: {
  j: RoomEntry; trail: WatcherAct[]; open: boolean; onToggle: () => void; now: number; canOperate: boolean; onAnswer: AnswerAct;
}) {
  if (!j.lastAct) return null;
  return (
    <div className="basis-full pl-5 text-muted-foreground">
      <div data-room-act className="flex flex-wrap items-center gap-2">
        <Bot className="size-3" aria-label="Waiting room watcher" />
        <ActLine a={j.lastAct} now={now} canOperate={canOperate} onAnswer={onAnswer} />
        <Button size="xs" variant="ghost" aria-expanded={open} title="Every act of the watcher on this job" onClick={onToggle}><ScrollText />Trail</Button>
      </div>
      {open && (
        <ul data-room-trail className="mt-1 space-y-0.5 border-l pl-3">
          {trail.length === 0 && <li>No act of the watcher names this job in the recent trail.</li>}
          {trail.map((a) => <li key={a.id}><ActLine a={a} now={now} canOperate={canOperate} onAnswer={onAnswer} /></li>)}
        </ul>
      )}
    </div>
  );
}

/** The room log: the watcher's acts and runs, newest first. */
export function RoomLog({ acts, runs, skipped, pace, jobs, now, canOperate, onAnswer }: {
  acts: WatcherAct[]; runs: WatcherRunView[]; skipped?: WatcherSkips; pace?: WatcherPace; jobs: readonly RoomEntry[]; now: number; canOperate: boolean; onAnswer: AnswerAct;
}) {
  const skips = skipText(skipped), paced = paceText(pace);
  const titles = new Map(jobs.map((j) => [j.jobId, j.title ?? (j.repo ? `${j.repo}#${j.number ?? '?'}` : j.jobId.slice(0, 8))]));
  const nameOf = (a: WatcherAct): string | undefined => (a.jobId ? titles.get(a.jobId) ?? a.jobId.slice(0, 8) : a.jobIds ? `${a.jobIds.length} jobs` : undefined);
  const log = roomLog(acts, runs, 40);
  // Issue #3504: 10 to a page, so the room log does not push the page long.
  const page = usePaged(log, 10);
  return (
    <Panel title="Room log" icon={Bot} count={log.length ? String(log.length) : ''} bodyClassName="p-0 text-xs">
      {paced && <div data-room-pace className="border-b px-3 py-1 text-muted-foreground">{paced}</div>}
      {skips && <div data-room-skips className="border-b px-3 py-1 text-muted-foreground">{skips}</div>}
      {log.length === 0 && <div className="p-3"><Empty>The waiting room watcher has not acted yet.</Empty></div>}
      {log.length > 0 && (
        <ul data-room-log className="divide-y">
          {page.shown.map((e) => (
            <li key={e.kind === 'act' ? `a:${e.act.id}` : `r:${e.run.jobId}`} className="px-3 py-1">
              {e.kind === 'act'
                ? <ActLine a={e.act} now={now} canOperate={canOperate} onAnswer={onAnswer} {...(nameOf(e.act) ? { job: nameOf(e.act)! } : {})} />
                : <span className="text-muted-foreground"><a href={`#job/${e.run.jobId}`} className="hover:underline">{runText(e.run)}</a> · <span title={e.run.startedAt}>{ago(e.run.startedAt, now)}</span></span>}
            </li>
          ))}
        </ul>
      )}
      <Pager p={page} onPage={page.setPage} className="border-t px-3 py-2" />
    </Panel>
  );
}
