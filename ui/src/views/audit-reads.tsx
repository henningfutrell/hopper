// The audit read log (issue #3323): the Reads tab of the agent-call audit (#agent-calls/reads). Each read of an agent-call
// record, a list or a search of them, a job's transcript or a transcript archive, and each read of this log, newest first,
// with filters by reader, record, job, kind and time, a page at a time (GET /api/audit-reads). Reading it is recorded too, as
// one entry. An admin's; the same entries as `hopper audit reads`.
import { Eye } from 'lucide-react';
import { useEffect, useState } from 'react';
import { Empty, Panel } from '@/components/panel';
import { FIELD } from '@/components/plugin-form';
import { Button } from '@/components/ui/button';
import { get } from '@/lib/api';
import { auditQuery, NO_READ_FILTERS, readReader, readWhat, type ReadFilters } from '@/model/agent-calls';
import { zonedTime } from '@/model/format';
import type { AuditReadPage } from '@/model/wire';
import { useCanAdmin } from '@/store/selectors';

const KINDS = ['', 'call', 'calls', 'transcript', 'archive', 'archive-entry', 'archive-download', 'daily-archive-download', 'reads'] as const;
const TEXTS: readonly [keyof ReadFilters, string][] = [['reader', 'Reader'], ['record', 'Record'], ['job', 'Job']];

function Filters({ given, onApply }: { given: ReadFilters; onApply: (f: ReadFilters) => void }) {
  const [draft, setDraft] = useState(given);
  const set = (k: keyof ReadFilters) => (e: { target: { value: string } }) => setDraft({ ...draft, [k]: e.target.value });
  return (
    <form data-slot="read-filters" className="grid grid-cols-2 gap-2 text-xs sm:grid-cols-3" onSubmit={(e) => { e.preventDefault(); onApply(draft); }}>
      {TEXTS.map(([k, label]) => (
        <label key={k} className="space-y-1"><span className="text-muted-foreground">{label}</span><input name={k} className={FIELD} value={draft[k]} onChange={set(k)} /></label>
      ))}
      <label className="space-y-1"><span className="text-muted-foreground">Kind</span>
        <select name="kind" className={FIELD} value={draft.kind} onChange={set('kind')}>{KINDS.map((c) => <option key={c} value={c}>{c || 'any'}</option>)}</select></label>
      <label className="space-y-1"><span className="text-muted-foreground">From</span><input name="since" type="datetime-local" className={FIELD} value={draft.since} onChange={set('since')} /></label>
      <label className="space-y-1"><span className="text-muted-foreground">Before</span><input name="until" type="datetime-local" className={FIELD} value={draft.until} onChange={set('until')} /></label>
      <div className="col-span-2 flex gap-2 sm:col-span-3">
        <Button size="sm" type="submit">Apply</Button>
        <Button size="sm" variant="ghost" type="button" onClick={() => { setDraft(NO_READ_FILTERS); onApply(NO_READ_FILTERS); }}>Clear</Button>
      </div>
    </form>
  );
}

/** The entries the filters select, a page at a time; made again (by its key) when the filters change. */
function Entries({ filters }: { filters: ReadFilters }) {
  const [page, setPage] = useState<AuditReadPage | undefined>();
  const [error, setError] = useState<string | undefined>();
  useEffect(() => {
    let gone = false;
    get<AuditReadPage>(`/api/audit-reads${auditQuery(filters)}`).then((p) => { if (!gone) setPage(p); }, (e: unknown) => { if (!gone) setError((e as Error).message); });
    return () => { gone = true; };
  }, [filters]);
  const older = async () => {
    if (!page?.next) return;
    try {
      const p = await get<AuditReadPage>(`/api/audit-reads${auditQuery(filters, page.next)}`);
      setPage({ reads: [...page.reads, ...p.reads], ...(p.next ? { next: p.next } : {}) });
    } catch (e) { setError((e as Error).message); }
  };
  return (
    <>
      {error ? <p data-slot="audit-reads-error" className="text-sm text-bad">{error}</p> : !page ? <Empty>reading the read log…</Empty>
        : page.reads.length === 0 ? <p data-slot="audit-reads-none" className="text-sm text-muted-foreground">No read matches.</p> : (
          <table data-slot="audit-reads" className="w-full text-left text-xs">
            <thead><tr className="text-muted-foreground"><th className="pr-2">When</th><th className="pr-2">Reader</th><th className="pr-2">What</th><th>Job</th></tr></thead>
            <tbody>{page.reads.map((r) => (
              <tr key={r.id} data-audit-read={r.id} className="border-t align-top">
                <td className="py-1 pr-2 whitespace-nowrap">{zonedTime(r.at)}</td>
                <td className="py-1 pr-2">{readReader(r)}</td>
                <td className="py-1 pr-2 break-words">{readWhat(r)}</td>
                <td className="py-1">{r.jobId ? <a className="underline" href={`#job/${encodeURIComponent(r.jobId)}`}>{r.jobId.slice(0, 8)}</a> : '—'}</td>
              </tr>
            ))}</tbody>
          </table>
        )}
      {page?.next && <Button size="sm" variant="outline" onClick={() => void older()}>Load older reads</Button>}
    </>
  );
}

export function AuditReads() {
  const admin = useCanAdmin();
  const [filters, setFilters] = useState<ReadFilters>(NO_READ_FILTERS);
  if (!admin) return <Panel title="Read log" icon={Eye}><p className="text-sm text-muted-foreground">Reading the read log needs the admin role.</p></Panel>;
  return (
    <Panel title="Read log" icon={Eye} className="max-w-6xl" bodyClassName="space-y-3"
      action={<a className="text-xs underline" href="#agent-calls">Agent calls</a>}>
      <p className="text-xs text-muted-foreground">
        Each read of an agent call, a list or a search of them, a transcript or a transcript archive, and each read of this log: who read, when, which way
        and what. Reading this log adds one entry. Only the retention in Settings removes an entry.
      </p>
      <Filters key={JSON.stringify(filters)} given={filters} onApply={setFilters} />
      <Entries key={auditQuery(filters)} filters={filters} />
      <p className="text-xs text-muted-foreground">The same entries: <code>hopper audit reads</code>, and <code>GET /api/audit-reads</code> for an agent with a grant.</p>
    </Panel>
  );
}
