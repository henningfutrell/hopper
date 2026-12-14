// The agent-call audit (issue #3322): one view of every agent-call record, from every part of the hopper — job agents,
// watcher runs, conductor turns, question and review levels, TL;DRs, fences, triage, completion model reviews, drafting, Jev,
// the gate router, plugins. Filters (caller, callee, class, project, repository, job, issue, outcome, time range) and a search
// over prompts and answers, applied together, a page at a time (GET /api/agent-calls). A record opens with its dialogue as
// turns, as the job's transcript shows them (GET /api/agent-calls/:id). #agent-calls/job=<id> opens a job's calls;
// #agent-calls/<id> opens one record; #agent-calls/reads, an admin's, the audit read log (issue #3323). An operator's; the same
// records as `hopper audit calls`.
import { MessagesSquare, X } from 'lucide-react';
import { useEffect, useState } from 'react';
import { Empty, Panel } from '@/components/panel';
import { FIELD } from '@/components/plugin-form';
import { Button } from '@/components/ui/button';
import { useSection } from '@/app/routes';
import { get } from '@/lib/api';
import { auditQuery, auditSection, callActor, callCallee, callUse, NO_FILTERS, type AuditFilters } from '@/model/agent-calls';
import { zonedTime } from '@/model/format';
import type { AgentCallAuditPage, AgentCallAuditRecord, AgentCallRecord } from '@/model/wire';
import { useCanAdmin, useCanOperate } from '@/store/selectors';
import { AuditReads } from './audit-reads';
import { Turn } from './job-transcript';

const CLASSES = ['', 'job', 'supporting'] as const;
const OUTCOMES = ['', 'started', 'answered', 'error', 'timeout', 'cancelled', 'cut_off'] as const;
const TEXTS: readonly [keyof AuditFilters, string][] = [['caller', 'Caller'], ['callee', 'Callee'], ['project', 'Project'], ['repo', 'Repository'], ['job', 'Job'], ['issue', 'Issue']];

const open = (id: string): void => { window.location.hash = `#agent-calls/${encodeURIComponent(id)}`; };

function Filters({ given, onApply }: { given: AuditFilters; onApply: (f: AuditFilters) => void }) {
  const [draft, setDraft] = useState(given);
  const set = (k: keyof AuditFilters) => (e: { target: { value: string } }) => setDraft({ ...draft, [k]: e.target.value });
  return (
    <form data-slot="audit-filters" className="grid grid-cols-2 gap-2 text-xs sm:grid-cols-4" onSubmit={(e) => { e.preventDefault(); onApply(draft); }}>
      <label className="col-span-2 space-y-1 sm:col-span-4"><span className="text-muted-foreground">Search prompts and answers</span>
        <input name="q" className={FIELD} value={draft.q} onChange={set('q')} placeholder="words, each must be in the dialogue" /></label>
      {TEXTS.map(([k, label]) => (
        <label key={k} className="space-y-1"><span className="text-muted-foreground">{label}</span><input name={k} className={FIELD} value={draft[k]} onChange={set(k)} /></label>
      ))}
      <label className="space-y-1"><span className="text-muted-foreground">Class</span>
        <select name="class" className={FIELD} value={draft.class} onChange={set('class')}>{CLASSES.map((c) => <option key={c} value={c}>{c || 'any'}</option>)}</select></label>
      <label className="space-y-1"><span className="text-muted-foreground">Outcome</span>
        <select name="outcome" className={FIELD} value={draft.outcome} onChange={set('outcome')}>{OUTCOMES.map((c) => <option key={c} value={c}>{c || 'any'}</option>)}</select></label>
      <label className="space-y-1"><span className="text-muted-foreground">From</span><input name="since" type="datetime-local" className={FIELD} value={draft.since} onChange={set('since')} /></label>
      <label className="space-y-1"><span className="text-muted-foreground">Before</span><input name="until" type="datetime-local" className={FIELD} value={draft.until} onChange={set('until')} /></label>
      <div className="col-span-2 flex gap-2 sm:col-span-4">
        <Button size="sm" type="submit">Apply</Button>
        <Button size="sm" variant="ghost" type="button" onClick={() => { setDraft(NO_FILTERS); onApply(NO_FILTERS); }}>Clear</Button>
      </div>
    </form>
  );
}

function Row({ call }: { call: AgentCallRecord }) {
  return (
    <tr data-agent-call={call.id} className="cursor-pointer border-t align-top hover:bg-muted/50" onClick={() => open(call.id)}>
      <td className="py-1 pr-2 whitespace-nowrap">{zonedTime(call.startedAt)}</td>
      <td className="py-1 pr-2 font-mono">{call.caller.subsystem}</td>
      <td className="py-1 pr-2">{callCallee(call)}</td>
      <td className="py-1 pr-2">{call.class}</td>
      <td className="py-1 pr-2">{call.scope.jobId ? <a className="underline" href={`#job/${encodeURIComponent(call.scope.jobId)}`} onClick={(e) => e.stopPropagation()}>{call.scope.jobId.slice(0, 8)}</a> : '—'}</td>
      <td className="py-1 pr-2">{call.outcome}</td>
      <td className="py-1">{callUse(call)}</td>
    </tr>
  );
}

function Meta({ call }: { call: AgentCallRecord }) {
  const s = call.scope;
  const rows: [string, React.ReactNode][] = [
    ['Caller', `${call.caller.subsystem} (${callActor(call)})`], ['Callee', callCallee(call)], ['Class', call.class], ['Outcome', call.outcome],
    ['Started', zonedTime(call.startedAt)], ['Ended', call.endedAt ? `${zonedTime(call.endedAt)}${call.durationMs !== undefined ? ` (${(call.durationMs / 1000).toFixed(1)} s)` : ''}` : '—'],
    ['Tokens and cost', callUse(call)], ['Project', s.project ?? '—'], ['Repository', s.repo ?? '—'], ['Issue', s.issue ?? '—'],
    ['Job', s.jobId ? <a className="underline" href={`#job/${encodeURIComponent(s.jobId)}`}>{s.jobId}</a> : '—'],
  ];
  return (
    <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-xs">
      {rows.map(([k, v]) => <div key={k} className="contents"><dt className="text-muted-foreground">{k}</dt><dd className="break-words">{v}</dd></div>)}
      {call.error && <><dt className="text-muted-foreground">Error</dt><dd className="break-words text-bad">{call.error}</dd></>}
    </dl>
  );
}

function Record({ id }: { id: string }) {
  const [read, setRead] = useState<AgentCallAuditRecord | undefined>();
  const [error, setError] = useState<string | undefined>();
  useEffect(() => {
    let gone = false;
    get<AgentCallAuditRecord>(`/api/agent-calls/${encodeURIComponent(id)}`).then((r) => { if (!gone) setRead(r); }, (e: unknown) => { if (!gone) setError((e as Error).message); });
    return () => { gone = true; };
  }, [id]);
  return (
    <Panel title="Agent call" icon={MessagesSquare} className="max-w-5xl" bodyClassName="space-y-3"
      action={<Button size="sm" variant="ghost" onClick={() => { window.location.hash = '#agent-calls'; }}><X />Close</Button>}>
      {error ? <p data-slot="agent-call-error" className="text-sm text-bad">{error}</p> : !read ? <Empty>reading the record…</Empty> : (
        <div data-slot="agent-call-record" className="space-y-3">
          <Meta call={read.call} />
          {!read.dialogue ? <p className="text-xs text-muted-foreground">This record keeps no dialogue.</p> : (
            <div data-slot="agent-call-dialogue" className="space-y-4 rounded-md border p-3">
              <div className="text-xs text-muted-foreground">{read.dialogue.turns.length} turns{read.dialogue.truncated ? '; turns past the size cap were left out' : ''}</div>
              {read.dialogue.turns.map((t) => <Turn key={t.index} turn={t} running={false} />)}
            </div>
          )}
        </div>
      )}
    </Panel>
  );
}

/** The records the filters select, a page at a time; made again (by its key) when the filters change. */
function Calls({ filters }: { filters: AuditFilters }) {
  const [page, setPage] = useState<AgentCallAuditPage | undefined>();
  const [error, setError] = useState<string | undefined>();
  useEffect(() => {
    let gone = false;
    get<AgentCallAuditPage>(`/api/agent-calls${auditQuery(filters)}`).then((p) => { if (!gone) setPage(p); }, (e: unknown) => { if (!gone) setError((e as Error).message); });
    return () => { gone = true; };
  }, [filters]);
  const older = async () => {
    if (!page?.next) return;
    try {
      const p = await get<AgentCallAuditPage>(`/api/agent-calls${auditQuery(filters, page.next)}`);
      setPage({ calls: [...page.calls, ...p.calls], ...(p.next ? { next: p.next } : {}) });
    } catch (e) { setError((e as Error).message); }
  };
  return (
    <>
      {error ? <p data-slot="agent-calls-error" className="text-sm text-bad">{error}</p> : !page ? <Empty>reading the records…</Empty>
        : page.calls.length === 0 ? <p data-slot="agent-calls-none" className="text-sm text-muted-foreground">No agent call matches.</p> : (
          <table data-slot="agent-calls" className="w-full text-left text-xs">
            <thead><tr className="text-muted-foreground"><th className="pr-2">Started</th><th className="pr-2">Caller</th><th className="pr-2">Callee</th><th className="pr-2">Class</th><th className="pr-2">Job</th><th className="pr-2">Outcome</th><th>Use</th></tr></thead>
            <tbody>{page.calls.map((c) => <Row key={c.id} call={c} />)}</tbody>
          </table>
        )}
      {page?.next && <Button size="sm" variant="outline" onClick={() => void older()}>Load older calls</Button>}
    </>
  );
}

function List({ job }: { job?: string }) {
  const [filters, setFilters] = useState<AuditFilters>({ ...NO_FILTERS, ...(job ? { job } : {}) });
  const admin = useCanAdmin();
  return (
    <Panel title="Agent calls" icon={MessagesSquare} className="max-w-6xl" bodyClassName="space-y-3"
      {...(admin ? { action: <a data-slot="audit-reads-tab" className="text-xs underline" href="#agent-calls/reads">Read log</a> } : {})}>
      <p className="text-xs text-muted-foreground">
        Every agent or model call the hopper made or that went through it: job agents, watcher runs, conductor turns, question and review levels,
        TL;DRs, fences, triage, model reviews, drafts, Jev, the gate router and plugins. Select a call to read its dialogue.
      </p>
      <Filters key={JSON.stringify(filters)} given={filters} onApply={setFilters} />
      <Calls key={auditQuery(filters)} filters={filters} />
      <p className="text-xs text-muted-foreground">The same records: <code>hopper audit calls</code>, and <code>GET /api/agent-calls</code> for an agent with a grant.</p>
    </Panel>
  );
}

export function AgentCalls() {
  const operate = useCanOperate();
  const { job, record, reads } = auditSection(useSection());
  if (!operate) return <Panel title="Agent calls" icon={MessagesSquare}><p className="text-sm text-muted-foreground">Reading the agent calls needs the operator role.</p></Panel>;
  if (reads) return <AuditReads />;
  if (record) return <Record key={record} id={record} />;
  return <List key={job ?? ''} {...(job ? { job } : {})} />;
}
