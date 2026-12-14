// The job's transcript archive on its job view (issue #3320): an operator downloads the zip
// (GET /api/jobs/:id/transcript-archive), or opens its manifest (POST /ui/api/jobs/:id/transcript-archive): each entry with
// its caller, callee, class, time, tokens and cost. An entry with a file opens as turns, as the transcript shows them, a page
// at a time. The archive stays after the checkpoint is removed.
import { Archive, Download, X } from 'lucide-react';
import { useEffect, useState } from 'react';
import { toast } from 'sonner';
import { Empty, Panel } from '@/components/panel';
import { Button } from '@/components/ui/button';
import { download, post } from '@/lib/api';
import { zonedTime } from '@/model/format';
import { entryCallee, entryTitle, entryUse } from '@/model/transcript-archives';
import type { Job, TranscriptArchiveEntry, TranscriptArchiveEntryPage, TranscriptArchiveView } from '@/model/wire';
import { useCanOperate } from '@/store/selectors';
import { Turn } from './job-transcript';

const PAGE = 20;

function EntryTurns({ path, read }: { path: string; read: (body: { path: string; before?: number; limit: number }) => Promise<TranscriptArchiveEntryPage> }) {
  const [page, setPage] = useState<TranscriptArchiveEntryPage | undefined>();
  const [error, setError] = useState<string | undefined>();
  useEffect(() => {
    let gone = false;
    read({ path, limit: PAGE }).then((p) => { if (!gone) setPage(p); }, (e: unknown) => { if (!gone) setError((e as Error).message); });
    return () => { gone = true; };
  }, [path, read]);
  const earlier = async () => {
    if (!page) return;
    try {
      const p = await read({ path, before: page.start, limit: PAGE });
      setPage({ ...p, turns: [...p.turns, ...page.turns] });
    } catch (e) { setError((e as Error).message); }
  };
  if (error) return <div data-slot="archive-entry-error" className="text-xs text-bad">{error}</div>;
  if (!page) return <Empty>reading the entry…</Empty>;
  return (
    <div data-slot="archive-entry-turns" className="max-h-[32rem] space-y-4 overflow-y-auto rounded-md border p-3">
      <div className="text-xs text-muted-foreground">{page.total} turns{page.start > 0 ? `; the newest ${page.total - page.start} shown` : ''}</div>
      {page.start > 0 && <Button size="sm" variant="outline" onClick={() => void earlier()}>Load earlier turns</Button>}
      {page.turns.map((t) => <Turn key={t.index} turn={t} running={false} />)}
    </div>
  );
}

function Row({ entry, open, onOpen }: { entry: TranscriptArchiveEntry; open: boolean; onOpen: () => void }) {
  return (
    <tr className="border-t align-top">
      <td className="py-1 pr-2">{entryTitle(entry)}</td>
      <td className="py-1 pr-2">{entry.class}</td>
      <td className="py-1 pr-2">{entryCallee(entry)}</td>
      <td className="py-1 pr-2">{entry.startedAt ? zonedTime(entry.startedAt) : entry.readAt ? zonedTime(entry.readAt) : '—'}</td>
      <td className="py-1 pr-2">{entryUse(entry)}</td>
      <td className="py-1">{entry.path && <Button size="sm" variant="ghost" aria-pressed={open} onClick={onOpen}>{open ? 'Close' : 'Read'}</Button>}</td>
    </tr>
  );
}

function ArchiveBody({ job }: { job: Job }) {
  const path = `/ui/api/jobs/${encodeURIComponent(job.id)}/transcript-archive`;
  const [view, setView] = useState<TranscriptArchiveView | undefined>();
  const [error, setError] = useState<string | undefined>();
  const [shown, setShown] = useState<string | undefined>();
  const [read] = useState(() => (body: { path: string; before?: number; limit: number }) => post<TranscriptArchiveEntryPage>(path, body));
  useEffect(() => {
    let gone = false;
    post<TranscriptArchiveView>(path, {}).then((v) => { if (!gone) setView(v); }, (e: unknown) => { if (!gone) setError((e as Error).message); });
    return () => { gone = true; };
  }, [path]);
  if (error) return <div data-slot="job-archive-error" className="text-xs text-muted-foreground">{error}</div>;
  if (!view) return <Empty>reading the archive…</Empty>;
  return (
    <div className="space-y-2">
      <div className="text-xs text-muted-foreground">
        {view.entries.length} entries, written {zonedTime(view.archive.writtenAt)}{view.archive.ended ? '' : ' while the job was at work'}.
      </div>
      <table data-slot="job-archive-manifest" className="w-full text-left text-xs">
        <thead><tr className="text-muted-foreground"><th className="pr-2">Entry</th><th className="pr-2">Class</th><th className="pr-2">Callee</th><th className="pr-2">Time</th><th className="pr-2">Use</th><th /></tr></thead>
        <tbody>{view.entries.map((e, i) => <Row key={e.path ?? `${e.kind}-${i}`} entry={e} open={shown === e.path} onOpen={() => setShown(shown === e.path ? undefined : e.path)} />)}</tbody>
      </table>
      {shown && <EntryTurns path={shown} read={read} />}
    </div>
  );
}

export function JobTranscriptArchive({ job }: { job: Job }) {
  const operate = useCanOperate();
  const [open, setOpen] = useState(false);
  if (!operate) return null;
  const save = () => download(`/api/jobs/${encodeURIComponent(job.id)}/transcript-archive`, `job-${job.id}-transcripts.zip`).catch((e: unknown) => { toast.error((e as Error).message); });
  return (
    <Panel title="Transcript archive" icon={Archive} bodyClassName="space-y-2"
      action={open ? <Button size="sm" variant="ghost" onClick={() => setOpen(false)}><X />Close</Button> : undefined}>
      <div data-slot="job-transcript-archive" className="space-y-2">
        <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
          {!open && <Button size="sm" variant="outline" onClick={() => setOpen(true)}><Archive />Open archive</Button>}
          <Button size="sm" variant="outline" onClick={() => void save()}><Download />Download zip</Button>
          <a data-slot="job-agent-calls" className="underline" href={`#agent-calls/job=${encodeURIComponent(job.id)}`}>All agent calls of this job</a>
          {!open && <span>Every transcript of this job, kept after its checkpoint: its agent&apos;s session, its subagents and the supporting calls made for it.</span>}
        </div>
        {open && <ArchiveBody job={job} />}
      </div>
    </Panel>
  );
}
