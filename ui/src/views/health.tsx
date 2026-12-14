// The Health page (issue #3341): the health list — every current red item across the hopper, from GET /api/red —, red
// first, each with its source and part, its severity, what failed, when it was first and last seen, how many times, what it
// relates to, a likely cause and the suggested fix, with its command to copy and the place in the UI to change. A cleared
// item stays a while, marked. A job failure links to its card on Failures. Read when shown, then each minute.
import { HeartPulse } from 'lucide-react';
import { LogBlock } from '@/components/log-block';
import { Panel } from '@/components/panel';
import { useNow } from '@/hooks/use-now';
import { ago } from '@/model/format';
import { RED_SOURCE_LABEL, type RedItem } from '@/model/red';
import { useRedList } from '@/app/red-banner';

function Related({ item }: { item: RedItem }) {
  const r = item.related;
  const parts = [
    r.repo && <span key="repo">{r.repo}</span>,
    r.issue && <span key="issue">{r.issue}</span>,
    r.jobId && <a key="job" className="underline" href={`#job/${encodeURIComponent(r.jobId)}`}>job {r.jobId.slice(0, 8)}</a>,
    r.agentCallId && <a key="call" className="underline" href={`#agent-calls/${encodeURIComponent(r.agentCallId)}`}>agent call {r.agentCallId.slice(0, 8)}</a>,
    r.url && <a key="url" className="underline" href={r.url} target="_blank" rel="noreferrer">link</a>,
  ].filter(Boolean);
  return parts.length ? <p className="flex flex-wrap gap-2 text-xs text-muted-foreground">{parts}</p> : null;
}

function Item({ item, now }: { item: RedItem; now: number }) {
  const cleared = item.clearedAt !== undefined;
  const tone = cleared ? 'text-muted-foreground' : item.severity === 'critical' ? 'text-bad' : 'text-warn';
  return (
    <li data-red-item={item.id} className="space-y-1.5 border-b py-3 last:border-b-0">
      <p className="flex flex-wrap items-baseline gap-2">
        <span className={`text-xs font-semibold uppercase ${tone}`}>{cleared ? 'cleared' : item.severity}</span>
        <span className="font-medium">{item.what}</span>
        <span className="text-xs text-muted-foreground">{RED_SOURCE_LABEL[item.source]} · {item.subsystem}</span>
      </p>
      <p className="text-xs text-muted-foreground">
        {item.count === 1 ? 'Once' : `${item.count} times`}, first seen {ago(item.firstSeen, now)}, last seen {ago(item.lastSeen, now)}
        {cleared && <>, cleared {ago(item.clearedAt, now)}</>}.
      </p>
      <p className="text-sm break-words">Likely cause: {item.cause}</p>
      <p className="text-sm">Fix: {item.fix.text}{item.fix.setting && <> <a className="underline" href={item.fix.setting}>Open it</a></>}</p>
      {item.fix.command && <LogBlock title="Command" copy={item.fix.command} contentClassName="text-[11px]">{item.fix.command}</LogBlock>}
      <Related item={item} />
    </li>
  );
}

export function Health() {
  const list = useRedList();
  const now = useNow();
  return (
    <Panel title="Health" icon={HeartPulse} count={list?.red} className="max-w-4xl">
      {!list ? <p className="text-sm text-muted-foreground">Loading…</p>
        : list.items.length === 0 ? <p data-red-none className="text-sm text-muted-foreground">Nothing is red. Each part of the hopper works.</p>
          : <ul className="text-sm">{list.items.map((i) => <Item key={i.id} item={i} now={now} />)}</ul>}
      <p className="mt-2 text-xs text-muted-foreground">The same list: <code>hopper red</code>, and <code>GET /api/red</code> for an agent with a grant.</p>
    </Panel>
  );
}
