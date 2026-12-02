// A job's model calls on its job view (issue #3019, part 3), next to its Tokens panel: GET /api/jobs/:id/usage, read again as
// the job's state changes — how its harness is metered (an unmetered job says so, never zero), the model it asked for next
// to the models it ran, and one row per model call, newest first. Counts and identifiers only, as the daemon keeps them.
import { Activity } from 'lucide-react';
import { useEffect, useState } from 'react';
import { Empty, Panel } from '@/components/panel';
import { get } from '@/lib/api';
import { eventCells, HARNESS_NAMES, meteringLine, routingLine, type JobUsage } from '@/model/usage-events';
import type { Job } from '@/model/wire';

/** The most rows shown; the rest are counted. */
const SHOWN = 50;

export function JobUsageEvents({ job }: { job: Job }) {
  const [view, setView] = useState<JobUsage | null>(null);
  useEffect(() => {
    let gone = false;
    get<JobUsage>(`/api/jobs/${encodeURIComponent(job.id)}/usage`).then((v) => { if (!gone && Array.isArray(v?.events) && v.metering) setView(v); }, () => { if (!gone) setView(null); });
    return () => { gone = true; };
  }, [job.id, job.status]);
  if (!view) return null;
  const routing = routingLine(view.routing);
  return (
    <Panel title="Model calls" icon={Activity} count={view.events.length} bodyClassName="space-y-1 p-3 text-sm">
      <div data-slot="job-usage-metering" className={view.metering.metered ? 'text-xs text-muted-foreground' : 'font-medium text-warn'}>{meteringLine(view.metering)}</div>
      {routing && <div data-slot="job-usage-routing" className={routing.differs ? 'text-xs text-warn' : 'text-xs text-muted-foreground'}>{routing.text}</div>}
      {view.metering.metered && view.events.length === 0 && <Empty><span data-slot="job-usage-none">No model call read yet.</span></Empty>}
      {view.events.length > 0 && (
        <div className="overflow-x-auto">
          <table data-slot="job-usage-events" className="w-full text-xs">
            <thead className="text-left text-muted-foreground">
              <tr><th className="pr-3 font-normal">Time (UTC)</th><th className="pr-3 font-normal">Harness</th><th className="pr-3 font-normal">Model</th><th className="pr-3 font-normal">Tokens</th><th className="pr-3 font-normal">Cost</th><th className="pr-3 font-normal">Took</th><th className="font-normal">Tools</th></tr>
            </thead>
            <tbody>
              {view.events.slice(0, SHOWN).map((e) => {
                const c = eventCells(e);
                return (
                  <tr key={`${e.session}|${e.id}`} data-slot="job-usage-event" className={e.status === 'error' ? 'text-bad' : undefined}>
                    <td className="pr-3 font-mono">{c.at}</td><td className="pr-3">{HARNESS_NAMES[e.harness]}</td><td className="pr-3 font-mono">{c.model}</td>
                    <td className="pr-3">{c.tokens}</td><td className="pr-3">{c.cost}</td><td className="pr-3">{c.took}</td><td>{c.tools}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
          {view.events.length > SHOWN && <div className="pt-1 text-xs text-muted-foreground">{`And ${view.events.length - SHOWN} more: hopper usage events --job ${job.id}`}</div>}
        </div>
      )}
    </Panel>
  );
}
