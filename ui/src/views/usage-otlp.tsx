// The usage OTLP export (issue #3076 part 5), in Settings → Usage pull, an admin's: on or off, the OTLP URL, which signals,
// how often, and how many usage events a request. Saved to the daemon with the usage pull settings
// (POST /ui/api/usage-pull-settings, `otlp`), applied at the next interval, without a restart.
import { Send } from 'lucide-react';
import { useState } from 'react';
import { toast } from 'sonner';
import { Panel } from '@/components/panel';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { post, RoleRefused, SessionRejected } from '@/lib/api';
import { OTLP_SIGNAL_WORDS, usageOtlpDraft, usageOtlpPatch, usageOtlpSummary, type UsageOtlpDraft } from '@/model/usage-otlp';
import type { UsagePullSettings } from '@/model/wire';
import { useHopper } from '@/store';

function Form({ view, onSaved }: { view: UsagePullSettings; onSaved: (v: UsagePullSettings) => void }) {
  const [draft, setDraft] = useState<UsageOtlpDraft>(() => usageOtlpDraft(view.otlp));
  const [busy, setBusy] = useState(false);
  const checked = usageOtlpPatch(view.otlp, draft);
  const save = async () => {
    if (!checked.ok || !checked.patch) return;
    setBusy(true);
    try {
      onSaved(await post<UsagePullSettings>('/ui/api/usage-pull-settings', checked.patch));
      toast.success('Usage OTLP export saved');
    } catch (e) {
      if (e instanceof SessionRejected) useHopper.setState({ authed: false, user: null });
      toast.error(e instanceof RoleRefused ? 'Only an admin changes the usage OTLP export' : (e as Error).message);
    }
    setBusy(false);
  };
  const text = (key: 'url' | 'intervalSeconds' | 'batchSize', label: string, unit: string, wide = false) => (
    <label className="flex flex-wrap items-center gap-2">
      <span className="min-w-56">{label}</span>
      <Input className={`h-8 ${wide ? 'w-80' : 'w-32'}`} aria-label={label} disabled={busy} value={draft[key]} onChange={(e) => setDraft({ ...draft, [key]: e.target.value })} />
      <span className="text-xs text-muted-foreground">{unit}</span>
    </label>
  );
  const tick = (key: 'on' | 'metrics' | 'logs', label: string) => (
    <label className="flex items-center gap-2">
      <input type="checkbox" disabled={busy} checked={draft[key]} onChange={(e) => setDraft({ ...draft, [key]: e.target.checked })} />
      {label}
    </label>
  );
  return (
    <div data-slot="usage-otlp" className="space-y-3 text-sm">
      <p data-slot="usage-otlp-summary" className="font-medium">{usageOtlpSummary(view.otlp)}</p>
      <p className="text-xs text-muted-foreground">
        The hopper sends OTLP over HTTP and JSON to an OpenTelemetry collector: the usage stats to <code>/v1/metrics</code>, with the names and labels
        of the usage metrics, and each usage event to <code>/v1/logs</code>. It sends counts and identifiers only, and no credential.
      </p>
      {tick('on', 'Usage OTLP export on')}
      {text('url', 'OTLP URL', 'for example http://collector:4318', true)}
      {tick('metrics', `Send ${OTLP_SIGNAL_WORDS.metrics}`)}
      {tick('logs', `Send ${OTLP_SIGNAL_WORDS.logs}`)}
      {text('intervalSeconds', 'Interval', 'seconds between exports, 10 to 86400')}
      {text('batchSize', 'Events a request', 'usage events in one logs request, 1 to 10000')}
      {!checked.ok && <p role="alert" className="text-xs text-destructive">{checked.error}</p>}
      <Button size="sm" disabled={busy || !checked.ok || !checked.patch} onClick={() => void save()}>Save</Button>
    </div>
  );
}

/** Keyed by the saved values, so a save starts the form from them. */
export function UsageOtlp({ view, onSaved }: { view: UsagePullSettings; onSaved: (v: UsagePullSettings) => void }) {
  return (
    <Panel title="Usage OTLP export" icon={Send} className="max-w-3xl">
      <Form key={JSON.stringify(view.otlp)} view={view} onSaved={onSaved} />
    </Panel>
  );
}
