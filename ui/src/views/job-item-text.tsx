// A job's item text on its job view (issue #3585): when the item's snapshot — the approved text its jobs run — was recorded,
// whether the issue changed since (with the text-change card to decide it), and when the job's session was last told its
// item's text by an item update. Read from GET /api/jobs/:id/item-text again whenever the job's change or told text moves.
import { FileText } from 'lucide-react';
import { useEffect, useState } from 'react';
import { Panel } from '@/components/panel';
import { TextChangeCard } from '@/components/text-change';
import { get } from '@/lib/api';
import { zonedTime } from '@/model/format';
import { changedText, snapshotReasonText } from '@/model/item-text';
import type { ItemTextView, Job } from '@/model/wire';

const At = ({ iso }: { iso: string }) => <time dateTime={iso} title={iso}>{zonedTime(iso)}</time>;

export function JobItemText({ job }: { job: Job }) {
  const [view, setView] = useState<ItemTextView | null>(null);
  const key = `${job.id} ${job.textChange?.detectedAt ?? ''} ${job.itemTold?.at ?? ''}`;
  useEffect(() => {
    if (!job.source) return;
    let gone = false;
    get<ItemTextView>(`/api/jobs/${encodeURIComponent(job.id)}/item-text`).then((v) => { if (!gone) setView(v); }, () => { if (!gone) setView(null); });
    return () => { gone = true; };
  }, [key, job.id, job.source]);
  if (!job.source || !view?.snapshot) return null;
  const changed = changedText(view);
  return (
    <Panel title="Issue text" icon={FileText} bodyClassName="space-y-2">
      <div data-slot="job-item-text" className="space-y-1 text-xs">
        <div data-slot="snapshot-at">snapshot of the issue text: <At iso={view.snapshot.recordedAt} />, {snapshotReasonText(view.snapshot.reason)}</div>
        <div data-slot="item-changed" data-changed={changed ? 'yes' : 'no'} className={changed ? 'text-warn' : 'text-muted-foreground'}>
          {changed ?? 'The issue has not changed since the snapshot, or a person decided its change.'}
        </div>
        {view.toldAt && <div data-slot="told-at" className="text-muted-foreground">the job was last told the issue text: <At iso={view.toldAt} /></div>}
      </div>
      <TextChangeCard job={job} />
    </Panel>
  );
}
