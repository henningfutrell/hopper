// Failures (issue #509): what the failure assessor made of the failed jobs. What is left first (issue #517): how
// many failed jobs are not assessed yet and how many need a person. Then Needs a person (issue #516) —
// every failed job automatic handling ended for whose hand-off is open, with its own count; each card first says what
// happened in one plain sentence, from the real state of the job's pull requests and issue (issue #621), then the
// recommended resolution as the main button with why, and a person resolves it there with a note (issue #551): Continue,
// Run again, Done, Won't do, each saying what it leads to, or why not now; the summary, the cause, the assessment and
// the raw error are behind Details. A resolved card says what was done, by whom, whether its issue was
// told, and links the job that follows; an admin names its cause from it —; then open problems — one shared cause,
// shown once with the jobs it hit and the ones held for it, with Resolve and Release failed jobs —; then the newest
// assessed failures still open (issues #529, #618), each with its decision, its summary and Retry; then Ended — the
// hand-offs closed and the failures that ended in the last day, history that waits on nobody (issue #618) —; then the
// profile and, for an admin, the settings. An action shows only when the daemon says it takes it now (`actions`) and the role may act; it
// updates live, read again on each assessor event. The assessment summary and a person's note are rendered as Markdown,
// sanitized (issue #569); the raw error stays as it was written. Each hand-off card and failure row has Report a bug on its
// job (issue #694), for an operator or admin. Work not pushed (issue #1010, kept-work.tsx) after Needs a person.
// A long page (issue #2353): the counts stay in view with Cards or Rows — in Rows a failure is one line —; Needs a
// person, Recent failures and Ended each fold and page, with no scroll box of their own; the mode and folds are kept. An
// empty section is not shown; when nothing waits at all, one empty state says so (issue #3504).
import { ProblemInstall } from '../components/problem-install'; import { ProblemLimit } from '../components/problem-limit';
import { ProblemStuck, resolvedByText } from '../components/problem-stuck';
import { LogBlock } from '@/components/log-block';
import { Archive, History, LayoutList, List, OctagonAlert, Play, RotateCcw, CircleCheck, UserRound } from 'lucide-react';
import { useState } from 'react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import { JobTitle } from '@/components/job';
import { Markdown, TldrLine } from '@/components/markdown';
import { HighTag } from '@/components/priority';
import { Empty, Panel } from '@/components/panel';
import { ModeToggle, Pager, usePaged } from '@/components/pager';
import { StatusBadge } from '@/components/status';
import { useNow } from '@/hooks/use-now';
import { useGroupOpen, usePagePref } from '@/hooks/use-page-pref';
import { ago } from '@/model/format';
import { CARDS_PER_PAGE, ROWS_PER_PAGE } from '@/model/page-prefs';
import {
  DECISION_LABEL, DECISION_TONE, HANDOFF_REASON_LABEL, RESOLUTIONS, countsText, handoffEndText, offered, outcomeText, plural, resolutionLeadsTo, resolutionsFor, writeBackText,
} from '@/model/failures';
import type { FailureRecordView, HandoffResolutionAction, HandoffView, ProblemView } from '@/model/wire';
import { failureAct, useHopper } from '@/store';
import { giveBack, PENDING, useGivingBack } from '@/store/give-back';
import { useCanAdmin, useCanOperate, useJobIndex } from '@/store/selectors';
import { cn } from '@/lib/utils';
import { ReportBugButton } from '@/app/bug-report';
import { FailureProfilePanel, NameCause } from './failure-profile';
import { FailureSettingsPanel } from './failure-settings';
import { WorkNotPushed } from './kept-work';
import { Stuck } from './stuck';

const MODES = [
  { mode: 'cards', label: 'Cards', icon: LayoutList, title: 'Each failure with its summary' },
  { mode: 'rows', label: 'Rows', icon: List, title: 'One line per failure' },
] as const;
type Mode = (typeof MODES)[number]['mode'];
const MODE_NAMES: readonly Mode[] = MODES.map((m) => m.mode);
const useMode = () => usePagePref<Mode>('failures.mode', 'cards', MODE_NAMES);

/** A page of a section's items: cards to a page, or rows in Rows. */
function useSectionPage<T>(items: readonly T[], rows: boolean) {
  const [mode] = useMode();
  return usePaged(items, rows && mode === 'rows' ? ROWS_PER_PAGE : CARDS_PER_PAGE, mode);
}

/** Where a problem applies, in words. */
function scopeText(p: ProblemView): string {
  const { machineId, executor } = p.scope;
  if (machineId && executor) return `${executor} on ${machineId}`;
  if (machineId) return `machine ${machineId}`;
  return executor ? `${executor} on every machine` : 'every machine';
}

/** A job no longer in the queue still says it is high priority, from its failure's or hand-off's tag (issue #535). */
function JobLine({ id, tag }: { id: string; tag?: { priority?: number; high?: boolean } }) {
  const job = useJobIndex().get(id);
  if (job) return <JobTitle job={job} />;
  return (
    <span className="flex items-center gap-1.5 font-mono text-xs text-muted-foreground">job {id.slice(0, 8)}
      {tag?.high && tag.priority !== undefined && <HighTag priority={tag.priority} />}</span>
  );
}

function ProblemCard({ p }: { p: ProblemView }) {
  const canAct = useCanOperate();
  const now = useNow();
  const [busy, setBusy] = useState(false);
  const open = p.status === 'open';
  const run = async (what: 'resolve' | 'release', done: string) => {
    setBusy(true);
    await failureAct(`/ui/api/failures/problems/${encodeURIComponent(p.id)}/${what}`, {}, done);
    setBusy(false);
  };
  const effect = !open ? `Resolved ${resolvedByText(p)} ${ago(p.resolvedAt, now)}.`
    : p.decision === 'redirect' ? 'New jobs it covers go to another machine; a job that cannot is held.' : 'New jobs it covers are held.';
  return (
    <div data-problem={p.id} className="min-w-0">
      <Panel title={p.title} icon={OctagonAlert} className={open ? 'border-bad/40' : ''} bodyClassName="space-y-2"
        action={<StatusBadge status={p.status} tone={open ? 'bad' : 'ok'} label={open ? (p.stuck ? 'open · stuck' : p.general ? 'open · recurring' : 'open') : 'resolved'} />}>
        <div className="text-sm text-muted-foreground">{effect}</div>
        {open && p.stuck && <ProblemStuck p={p} />}
        {p.limit && <ProblemLimit p={p} limit={p.limit} />}{p.install && <ProblemInstall p={p} install={p.install} />}
        <div className="flex flex-wrap gap-x-3 gap-y-1 text-xs text-muted-foreground">
          <span className="num">{plural(p.jobIds.length, 'job')}</span>
          <span className="num">{p.held.length} held</span>
          <span>on {scopeText(p)}</span>
          <span>since {ago(p.openedAt, now)}</span>
        </div>
        <ul className="space-y-1.5">{p.jobIds.slice(0, 8).map((id) => <li key={id}><JobLine id={id} /></li>)}</ul>
        {p.jobIds.length > 8 && <div className="text-xs text-muted-foreground">and {p.jobIds.length - 8} more</div>}
        {(offered(p.actions.resolve, canAct) || offered(p.actions.release, canAct)) && (
          <div className="flex flex-wrap gap-2 pt-1">
            {offered(p.actions.resolve, canAct) && <Button size="sm" disabled={busy} title="Closes the problem: every job it holds runs again, its failed jobs and the new jobs it kept from starting" onClick={() => void run('resolve', 'Problem resolved')}><CircleCheck />Resolve</Button>}
            {offered(p.actions.release, canAct) && <Button size="sm" variant="outline" disabled={busy} title="Only its failed jobs run again now; the problem stays open, and new jobs it covers stay held" onClick={() => void run('release', 'Held jobs released')}><Play />Release failed jobs</Button>}
          </div>
        )}
      </Panel>
    </div>
  );
}

/** The job that follows a hand-off (issue #551): the same job continued, or the new one; where to watch it. */
function FollowedBy({ h }: { h: HandoffView }) {
  if (!h.nextJobId) return null;
  return (
    <div data-slot="next-job" className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
      <span>{h.nextJobId === h.jobId ? 'Goes on as' : 'Followed by'}</span>
      <JobLine id={h.nextJobId} />
      <a href="#jobs/queue" className="underline-offset-4 hover:underline">in Queue →</a>
    </div>
  );
}

/** What a person did about it, when, with their note and link, and whether its issue was told. */
function Resolution({ h }: { h: HandoffView }) {
  const now = useNow();
  const r = h.resolution;
  if (!r) return null;
  const told = writeBackText(r);
  return (
    <div data-slot="resolution" className="space-y-1 rounded bg-muted/40 px-2 py-1.5 text-xs">
      <div className="flex flex-wrap gap-x-3 gap-y-1 text-muted-foreground">
        <span className="font-medium text-foreground">{handoffEndText(h)}</span>
        <span>by {r.by}</span>
        <span className="num" title={r.at}>{ago(r.at, now)}</span>
        {told && <span className={r.writeBack === 'written' ? '' : 'text-warn'}>{told}</span>}
      </div>
      {r.note && <Markdown text={r.note} />}
      {r.link && <a href={r.link} target="_blank" rel="noopener noreferrer" className="break-all underline underline-offset-4">{r.link}</a>}
    </div>
  );
}

/**
 * Resolve an open hand-off (issue #551): a note, a link for Done, and the resolutions — the card's recommended one as
 * the main button with why (issue #621), the others after it, each saying what it leads to. One the daemon refuses now
 * is said with its reason, never offered.
 */
function Resolve({ h }: { h: HandoffView }) {
  const [note, setNote] = useState('');
  const [link, setLink] = useState(h.card.link ?? '');
  const [busy, setBusy] = useState(false);
  const sent = useGivingBack((s) => s[h.jobId]);
  const run = async (action: HandoffResolutionAction, label: string) => {
    setBusy(true);
    const body = { action, ...(note.trim() ? { note: note.trim() } : {}), ...(action === 'done_by_hand' && link.trim() ? { link: link.trim() } : {}) };
    const path = `/ui/api/failures/handoffs/${encodeURIComponent(h.id)}/resolve`;
    // Continue and I fixed it answer at once (issue #1194): the item is given back after, and the stream says how it ended.
    const ok = action === 'continue' || action === 'fixed' ? await giveBack(h.jobId, action, { path, body }) : await failureAct(path, body, label);
    if (ok) { setNote(''); setLink(''); }
    setBusy(false);
  };
  return (
    <div data-slot="resolve" className="space-y-2">
      <Textarea aria-label="Note" className="min-h-16 text-sm" placeholder="What did you do, or what should the job do next? Your note goes to the job and to its issue."
        value={note} onChange={(e) => setNote(e.target.value)} />
      {h.actions.doneByHand.ok && (
        <Input aria-label="Link" className="h-8 text-sm" placeholder="Link to the work, for Done (pull request or commit)" value={link} onChange={(e) => setLink(e.target.value)} />
      )}
      <ul className="space-y-1.5">
        {resolutionsFor(h).map(({ action, key, label }) => {
          const allowed = h.actions[key];
          const needsNote = action === 'wont_do' && note.trim() === '';
          const main = action === h.card.recommended;
          return (
            <li key={action} data-resolution={action} data-recommended={main ? '' : undefined} className={cn('flex flex-wrap items-center gap-2', main ? 'text-sm' : 'text-xs')}>
              {allowed.ok
                ? <Button size={main ? 'sm' : 'xs'} variant={main ? 'default' : 'outline'} disabled={busy || needsNote || sent !== undefined} title={needsNote ? 'Say why in the note first' : undefined}
                  onClick={() => void run(action, label)}>{sent === action ? PENDING[action] : label}</Button>
                : <span className="font-medium text-muted-foreground">{label}:</span>}
              <span className={main && allowed.ok ? 'text-foreground' : 'text-muted-foreground'}>
                {allowed.ok ? (main ? h.card.why : resolutionLeadsTo(action, h)) : `not now — ${allowed.why}`}
              </span>
            </li>
          );
        })}
      </ul>
    </div>
  );
}

/** One hand-off: also in the critical job tracker (issue #2203). */
export function HandoffRow({ h }: { h: HandoffView }) {
  const canAct = useCanOperate();
  const canAdmin = useCanAdmin();
  const now = useNow();
  const open = h.status === 'open';
  const recommended = RESOLUTIONS.find((r) => r.action === h.card.recommended)!;
  return (
    <li data-handoff={h.id} className={cn('space-y-2 px-4 py-3', !open && 'opacity-80')}>
      <div className="flex items-start gap-2">
        <JobLine id={h.jobId} tag={h} />
        <span className="ml-auto flex shrink-0 items-center gap-2">
          <StatusBadge status={h.reason} tone={open ? 'question' : 'ok'} label={open ? HANDOFF_REASON_LABEL[h.reason] : handoffEndText(h)} />
        </span>
      </div>
      <div data-slot="what-happened" className="text-sm font-medium">{h.card.whatHappened}</div>
      {h.tldr && <TldrLine text={h.tldr.text} />}
      {open && canAct && <Resolve key={h.card.link ?? ''} h={h} />}
      {open && !canAct && (
        <div data-slot="recommended" className="text-sm text-muted-foreground"><span className="font-medium text-foreground">{recommended.label}: </span>{h.card.why}</div>
      )}
      <details data-slot="details" className="text-xs text-muted-foreground">
        <summary className="cursor-pointer select-none">Details</summary>
        <div className="mt-1 space-y-1">
          <Markdown text={h.summary} />
          {h.causeName && <div>Known cause: {h.causeName}</div>}
          <ul className="list-disc space-y-0.5 pl-4">{h.reasons.map((r) => <li key={r}>{r}</li>)}</ul>
          <LogBlock title="Error" copy={h.error} wrap contentClassName="max-h-40 text-xs">{h.error}</LogBlock>
        </div>
      </details>
      <Resolution h={h} />
      <FollowedBy h={h} />
      {canAdmin && h.signature && !h.causeName && (
        <div data-slot="learn" className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
          <span>Seen this before? Name its cause and what to do next time; the assessor follows it.</span>
          <NameCause signature={h.signature} label="Name this cause" />
        </div>
      )}
      <div className="flex flex-wrap gap-x-3 gap-y-1 text-xs text-muted-foreground">
        <span className="num" title={h.openedAt}>waiting since {ago(h.openedAt, now)}</span>
        {!open && h.closedAt && <span className="num" title={h.closedAt}>closed {ago(h.closedAt, now)}</span>}
        {h.causeName && <span>cause: {h.causeName}</span>}
        <span className="ml-auto"><ReportBugButton jobId={h.jobId} /></span>
      </div>
    </li>
  );
}

/** Needs a person: the open hand-offs only; a closed one is in Ended (issue #618). */
function NeedsAPerson({ handoffs }: { handoffs: HandoffView[] }) {
  const open = handoffs.filter((h) => h.status === 'open');
  const count = open.length > 0 ? <span data-slot="handoff-count" className="num grid h-5 min-w-5 place-items-center rounded-full bg-bad px-1.5 text-[11px] font-semibold text-background">{open.length}</span> : '';
  const [shown, toggle] = useGroupOpen('failures.needs-a-person');
  const page = useSectionPage(open, false);
  if (!open.length) return null;
  return (
    <div data-section="needs-a-person">
      <Panel title="Needs a person" icon={UserRound} count={count} bodyClassName="p-0" className={open.length ? 'border-bad/40' : ''} open={shown} onToggle={toggle}>
        <ul className="divide-y">{page.shown.map((h) => <HandoffRow key={h.id} h={h} />)}</ul>
        <Pager p={page} onPage={page.setPage} className="border-t px-4 py-2" />
      </Panel>
    </div>
  );
}

/** Ended (issue #618): the hand-offs closed and the failures that ended in the last day. History: nothing waits on them. */
function Ended({ handoffs, failures }: { handoffs: HandoffView[]; failures: FailureRecordView[] }) {
  const closed = handoffs.filter((h) => h.status === 'closed');
  const [shown, toggle] = useGroupOpen('failures.ended');
  const items = [...closed.map((h) => ({ h })), ...failures.map((r) => ({ r }))];
  const page = useSectionPage(items, false);
  if (!items.length) return null;
  return (
    <div data-section="ended">
      <Panel title="Ended in the last day" icon={Archive} count={items.length} bodyClassName="p-0" open={shown} onToggle={toggle}>
        <ul className="divide-y">{page.shown.map((i) => ('h' in i ? <HandoffRow key={i.h.id} h={i.h} /> : <FailureRow key={i.r.id} r={i.r} />))}</ul>
        <Pager p={page} onPage={page.setPage} className="border-t px-4 py-2" />
      </Panel>
    </div>
  );
}

function FailureRow({ r }: { r: FailureRecordView }) {
  const canAct = useCanOperate();
  const now = useNow();
  // Answered at once (issue #1194): the item is given back after, and the button waits until the stream says how it ended.
  const sent = useGivingBack((s) => s[r.jobId] !== undefined);
  const retry = () => giveBack(r.jobId, 'retry', { path: `/ui/api/failures/${encodeURIComponent(r.id)}/retry` });
  const [mode] = useMode();
  const oneLine = mode === 'rows';
  return (
    <li data-failure={r.id} data-row={oneLine ? '' : undefined} className={oneLine ? 'flex min-w-0 items-center px-4 py-1.5' : 'space-y-1.5 px-4 py-3'}>
      <div className="flex min-w-0 flex-1 items-center gap-2">
        <span className="min-w-0 truncate"><JobLine id={r.jobId} tag={r} /></span>
        {oneLine && <span className="num hidden shrink-0 text-xs text-muted-foreground sm:inline" title={r.at}>{ago(r.at, now)}</span>}
        <span className="ml-auto flex shrink-0 items-center gap-2">
          <StatusBadge status={r.decision} tone={DECISION_TONE[r.decision]} label={DECISION_LABEL[r.decision]} title={r.reasons.join('\n')} />
          {offered(r.actions.retry, canAct) && <Button size="xs" variant="outline" disabled={sent} onClick={() => void retry()}><RotateCcw />{sent ? PENDING.retry : 'Retry'}</Button>}
          <ReportBugButton jobId={r.jobId} />
        </span>
      </div>
      {!oneLine && <Markdown text={r.summary} className="text-sm" />}
      {!oneLine && <div className="flex flex-wrap gap-x-3 gap-y-1 text-xs text-muted-foreground">
        {r.causeName && <span>{r.causeName}</span>}
        <span>{outcomeText(r)}</span>
        {r.note && <span title={r.note} className="max-w-full truncate">{r.note}</span>}
        <span className="num ml-auto" title={r.at}>{ago(r.at, now)}</span>
      </div>}
    </li>
  );
}

export function Failures() {
  const failures = useHopper((s) => s.failures);
  const canAdmin = useCanAdmin();
  const [mode, setMode] = useMode();
  const [recentOpen, toggleRecent] = useGroupOpen('failures.recent');
  const recent = useSectionPage(failures?.recent ?? [], true);
  if (!failures) return <Panel title="Failures" icon={OctagonAlert}><Empty>failures not read yet</Empty></Panel>;
  const open = failures.problems.filter((p) => p.status === 'open');
  const resolved = failures.problems.filter((p) => p.status !== 'open');
  const left = failures.counts.failed + failures.counts.needsPerson, waiting = (failures.stuck?.length ?? 0) + failures.handoffs.filter((h) => h.status === 'open').length + failures.keptWork.length + open.length + failures.recent.length;
  return (
    <div className="space-y-3">
      <div data-slot="failures-bar" className="sticky top-14 z-20 -mx-1 flex flex-wrap items-center gap-2 bg-background/95 px-1 py-1.5 backdrop-blur-sm">
        <div data-section="failure-counts" className={`min-w-0 flex-1 text-sm ${left ? 'text-foreground' : 'text-muted-foreground'}`}>{countsText(failures.counts)}</div>
        <ModeToggle slot="failures-mode" value={mode} choices={MODES} onPick={setMode} />
      </div>
      <Stuck stuck={failures.stuck} />
      <NeedsAPerson handoffs={failures.handoffs} />
      <WorkNotPushed kept={failures.keptWork} />
      {open.length > 0 && <div className="grid grid-cols-1 gap-3 xl:grid-cols-2">{open.map((p) => <ProblemCard key={p.id} p={p} />)}</div>}
      {failures.recent.length > 0 && <div data-section="open-failures">
        <Panel title="Recent failures" icon={History} count={failures.recent.length} bodyClassName="p-0" open={recentOpen} onToggle={toggleRecent}>
          <ul className="divide-y">{recent.shown.map((r) => <FailureRow key={r.id} r={r} />)}</ul>
          <Pager p={recent} onPage={recent.setPage} className="border-t px-4 py-2" />
        </Panel>
      </div>}
      {waiting === 0 && <div data-section="nothing-failed"><Panel title="Failures" icon={CircleCheck}><Empty>Nothing failed that waits on you. No job needs a person, and no problem is open.</Empty></Panel></div>}
      <Ended handoffs={failures.handoffs} failures={failures.ended} />
      {resolved.length > 0 && <div className="grid grid-cols-1 gap-3 xl:grid-cols-2">{resolved.map((p) => <ProblemCard key={p.id} p={p} />)}</div>}
      <FailureProfilePanel view={failures} />
      {canAdmin && <FailureSettingsPanel settings={failures.settings} />}
    </div>
  );
}
