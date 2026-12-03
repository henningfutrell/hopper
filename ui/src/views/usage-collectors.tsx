// The usage collectors (issue #3076 part 6), in Settings → Usage pull, an admin's: the usage source instances whose plugin can
// collect, each on or off with what it last did, how often they collect, and how far back a first collect reads. Saved with
// the usage pull settings (POST /ui/api/usage-pull-settings, `collectors`), applied at the next look, without a restart.
import { Download } from 'lucide-react';
import { useEffect, useState } from 'react';
import { toast } from 'sonner';
import { Panel } from '@/components/panel';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { get, post, RoleRefused, SessionRejected } from '@/lib/api';
import { collectorLine, usageCollectorsDraft, usageCollectorsPatch, type UsageCollectorRow, type UsageCollectorsDraft } from '@/model/usage-collectors';
import type { UsagePullSettings } from '@/model/wire';
import { useHopper } from '@/store';

function Form({ view, rows, onSaved }: { view: UsagePullSettings; rows: UsageCollectorRow[]; onSaved: (v: UsagePullSettings) => void }) {
  const [draft, setDraft] = useState<UsageCollectorsDraft>(() => usageCollectorsDraft(view.collectors));
  const [busy, setBusy] = useState(false);
  const checked = usageCollectorsPatch(view.collectors, draft);
  const save = async () => {
    if (!checked.ok || !checked.patch) return;
    setBusy(true);
    try {
      onSaved(await post<UsagePullSettings>('/ui/api/usage-pull-settings', checked.patch));
      toast.success('Usage collectors saved');
    } catch (e) {
      if (e instanceof SessionRejected) useHopper.setState({ authed: false, user: null });
      toast.error(e instanceof RoleRefused ? 'Only an admin changes the usage collectors' : (e as Error).message);
    }
    setBusy(false);
  };
  const text = (key: 'intervalSeconds' | 'lookbackDays', label: string, unit: string) => (
    <label className="flex flex-wrap items-center gap-2">
      <span className="min-w-56">{label}</span>
      <Input className="h-8 w-32" aria-label={label} disabled={busy} value={draft[key]} onChange={(e) => setDraft({ ...draft, [key]: e.target.value })} />
      <span className="text-xs text-muted-foreground">{unit}</span>
    </label>
  );
  const toggle = (name: string, on: boolean) => setDraft({ ...draft, on: on ? [...draft.on, name] : draft.on.filter((n) => n !== name) });
  return (
    <div data-slot="usage-collectors" className="space-y-3 text-sm">
      <p className="text-xs text-muted-foreground">
        A usage collector is a usage source in Plugins whose plugin can read model calls from a usage or billing source you already granted. While it is
        on, the hopper keeps the calls it reads as usage events of no job, so the usage stats, the usage pull and the usage metrics count them. A
        collector never calls a model.
      </p>
      {rows.length === 0
        ? <p className="text-muted-foreground">No usage source can collect. Add a usage source whose plugin collects in Plugins.</p>
        : rows.map((c) => (
          <label key={c.name} className="flex items-start gap-2">
            <input type="checkbox" className="mt-1" aria-label={`Collect ${c.name}`} disabled={busy} checked={draft.on.includes(c.name)} onChange={(e) => toggle(c.name, e.target.checked)} />
            <span><span className="font-medium">{c.name}</span> <span className="text-xs text-muted-foreground">{collectorLine(c)}</span></span>
          </label>
        ))}
      {text('intervalSeconds', 'Interval', 'seconds between collects of each, 10 to 86400')}
      {text('lookbackDays', 'First collect reads back', 'days, 1 to 3650')}
      {!checked.ok && <p role="alert" className="text-xs text-destructive">{checked.error}</p>}
      <Button size="sm" disabled={busy || !checked.ok || !checked.patch} onClick={() => void save()}>Save</Button>
    </div>
  );
}

/** Keyed by the saved values, so a save starts the form from them. */
export function UsageCollectors({ view, onSaved }: { view: UsagePullSettings; onSaved: (v: UsagePullSettings) => void }) {
  const [rows, setRows] = useState<UsageCollectorRow[] | null>(null);
  useEffect(() => { get<{ collectors: UsageCollectorRow[] }>('/api/usage/collectors').then((v) => { setRows(v?.collectors ?? []); }, () => { setRows([]); }); }, [view]);
  return (
    <Panel title="Usage collectors" icon={Download} className="max-w-3xl">
      {rows ? <Form key={JSON.stringify(view.collectors)} view={view} rows={rows} onSaved={onSaved} /> : <p className="text-sm text-muted-foreground">Loading…</p>}
    </Panel>
  );
}
