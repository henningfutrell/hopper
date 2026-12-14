// The agent-call record settings (issue #3317), in Settings, an admin's: whether the hopper records each agent or model call,
// how many days a record is kept, the size cap of a record's dialogue, how many days a transcript archive is kept (issue #3320), and how many days an entry of the audit read log is kept (issue #3323). Saved to the daemon (POST /ui/api/agent-call-settings)
// and read at each call, without a restart. A shorter retention removes the older records at once.
import { MessagesSquare } from 'lucide-react';
import { useEffect, useState } from 'react';
import { toast } from 'sonner';
import { Panel } from '@/components/panel';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { get, post, RoleRefused, SessionRejected } from '@/lib/api';
import { agentCallSettingsPatch, KIB, type AgentCallSettings } from '@/model/agent-calls';
import { useHopper } from '@/store';

function Form({ view, onSaved }: { view: AgentCallSettings; onSaved: (v: AgentCallSettings) => void }) {
  const [draft, setDraft] = useState({ on: view.on, retentionDays: String(view.retentionDays), maxKib: String(Math.round(view.maxRecordBytes / KIB)), archiveDays: String(view.archiveRetentionDays), readLogDays: String(view.readLogRetentionDays) });
  const [busy, setBusy] = useState(false);
  const checked = agentCallSettingsPatch(view, draft);
  const save = async () => {
    if (!checked.ok || !checked.patch) return;
    setBusy(true);
    try {
      const saved = await post<AgentCallSettings & { pruned: number; prunedArchives: number; prunedReads: number }>('/ui/api/agent-call-settings', checked.patch);
      onSaved({ on: saved.on, retentionDays: saved.retentionDays, maxRecordBytes: saved.maxRecordBytes, archiveRetentionDays: saved.archiveRetentionDays, readLogRetentionDays: saved.readLogRetentionDays });
      const removed = [saved.pruned > 0 ? `${saved.pruned} older records` : '', saved.prunedArchives > 0 ? `${saved.prunedArchives} older transcript archives` : '', saved.prunedReads > 0 ? `${saved.prunedReads} older read log entries` : ''].filter(Boolean).join(' and ');
      toast.success(removed ? `Agent-call settings saved: ${removed} removed` : 'Agent-call settings saved');
    } catch (e) {
      if (e instanceof SessionRejected) useHopper.setState({ authed: false, user: null });
      toast.error(e instanceof RoleRefused ? 'Only an admin changes the agent-call settings' : (e as Error).message);
    }
    setBusy(false);
  };
  return (
    <div data-slot="agent-call-settings" className="space-y-3 text-sm">
      <p className="text-xs text-muted-foreground">
        The hopper keeps one record for each agent or model call that it starts, or that goes through it: which part of the hopper called, which agent or
        model answered, the job it was for, the tokens, the cost, the time and the outcome. The record also keeps the dialogue. The hopper removes secrets
        from it first. <a data-slot="agent-calls-link" className="underline" href="#agent-calls">Read the agent calls</a>.
      </p>
      <label className="flex items-center gap-2">
        <input type="checkbox" aria-label="Record agent calls" disabled={busy} checked={draft.on} onChange={(e) => setDraft({ ...draft, on: e.target.checked })} />
        <span>Record agent calls</span>
      </label>
      <label className="flex flex-wrap items-center gap-2">
        <span className="min-w-56">Keep records for</span>
        <Input className="h-8 w-24" inputMode="numeric" aria-label="Retention in days" disabled={busy} value={draft.retentionDays} onChange={(e) => setDraft({ ...draft, retentionDays: e.target.value })} />
        <span className="text-xs text-muted-foreground">days</span>
      </label>
      <label className="flex flex-wrap items-center gap-2">
        <span className="min-w-56">Most dialogue in one record</span>
        <Input className="h-8 w-24" inputMode="numeric" aria-label="Size cap in KiB" disabled={busy} value={draft.maxKib} onChange={(e) => setDraft({ ...draft, maxKib: e.target.value })} />
        <span className="text-xs text-muted-foreground">KiB. The hopper leaves out the turns past it, and the record says so.</span>
      </label>
      <label className="flex flex-wrap items-center gap-2">
        <span className="min-w-56">Keep transcript archives for</span>
        <Input className="h-8 w-24" inputMode="numeric" aria-label="Archive retention in days" disabled={busy} value={draft.archiveDays} onChange={(e) => setDraft({ ...draft, archiveDays: e.target.value })} />
        <span className="text-xs text-muted-foreground">days after the job ends. A job&apos;s archive holds all of its transcripts, and stays after its checkpoint is removed.</span>
      </label>
      <label className="flex flex-wrap items-center gap-2">
        <span className="min-w-56">Keep the read log for</span>
        <Input className="h-8 w-24" inputMode="numeric" aria-label="Read log retention in days" disabled={busy} value={draft.readLogDays} onChange={(e) => setDraft({ ...draft, readLogDays: e.target.value })} />
        <span className="text-xs text-muted-foreground">days. The read log records each read of the agent calls, the transcripts and the transcript archives. Only this retention removes an entry.</span>
      </label>
      {!checked.ok && <p role="alert" className="text-xs text-destructive">{checked.error}</p>}
      <Button size="sm" disabled={busy || !checked.ok || !checked.patch} onClick={() => void save()}>Save</Button>
    </div>
  );
}

/** Read when shown; keyed by the saved values, so a save starts the form from them. */
export function AgentCallSettingsView() {
  const [view, setView] = useState<AgentCallSettings | null>(null);
  useEffect(() => {
    get<Partial<AgentCallSettings>>('/api/agent-call-settings').then((v) => {
      if (typeof v?.on === 'boolean' && typeof v.retentionDays === 'number' && typeof v.maxRecordBytes === 'number' && typeof v.archiveRetentionDays === 'number' && typeof v.readLogRetentionDays === 'number') {
        setView({ on: v.on, retentionDays: v.retentionDays, maxRecordBytes: v.maxRecordBytes, archiveRetentionDays: v.archiveRetentionDays, readLogRetentionDays: v.readLogRetentionDays });
      }
    }, () => {});
  }, []);
  return (
    <Panel title="Agent calls" icon={MessagesSquare} className="max-w-3xl">
      {view ? <Form key={JSON.stringify(view)} view={view} onSaved={setView} /> : <p className="text-sm text-muted-foreground">Loading…</p>}
    </Panel>
  );
}
