// The usage pull settings (issue #3076 part 2), in Settings, an admin's: the range, grain and format the usage stats and
// the usage pull read when a query names none, the page size and its cap, the most buckets, the follow interval, and the
// usage metrics on loopback and across the LAN, the metrics token (part 4), and the usage OTLP export (part 5). Saved to the daemon (POST /ui/api/usage-pull-settings) and read at each
// read, without a restart.
import { DatabaseZap } from 'lucide-react';
import { useEffect, useState } from 'react';
import { toast } from 'sonner';
import { Panel } from '@/components/panel';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { get, post, RoleRefused, SessionRejected } from '@/lib/api';
import {
  FORMAT_CHOICES, GRAIN_CHOICES, RANGE_CHOICES, RANGE_WORDS, usagePullSettingsDraft, usagePullSettingsPatch, usagePullSettingsSummary, type UsagePullSettingsDraft,
} from '@/model/usage-pull-settings';
import type { UsagePullSettings } from '@/model/wire';
import { useHopper } from '@/store';
import { UsageMetricsToken } from '@/views/usage-metrics-token';
import { UsageOtlp } from '@/views/usage-otlp'; import { UsageCollectors } from '@/views/usage-collectors';
import { UsageSinks } from '@/views/usage-sinks';

function Form({ view, onSaved }: { view: UsagePullSettings; onSaved: (v: UsagePullSettings) => void }) {
  const [draft, setDraft] = useState<UsagePullSettingsDraft>(() => usagePullSettingsDraft(view));
  const [busy, setBusy] = useState(false);
  const checked = usagePullSettingsPatch(view, draft);
  const save = async () => {
    if (!checked.ok || !checked.patch) return;
    setBusy(true);
    try {
      onSaved(await post<UsagePullSettings>('/ui/api/usage-pull-settings', checked.patch));
      toast.success('Usage pull settings saved');
    } catch (e) {
      if (e instanceof SessionRejected) useHopper.setState({ authed: false, user: null });
      toast.error(e instanceof RoleRefused ? 'Only an admin changes the usage pull settings' : (e as Error).message);
    }
    setBusy(false);
  };
  const number = (key: 'pageSize' | 'pageMax' | 'maxBuckets' | 'followSeconds', label: string, unit: string) => (
    <label className="flex flex-wrap items-center gap-2">
      <span className="min-w-56">{label}</span>
      <Input className="h-8 w-32" inputMode="numeric" aria-label={label} disabled={busy} value={draft[key]} onChange={(e) => setDraft({ ...draft, [key]: e.target.value })} />
      <span className="text-xs text-muted-foreground">{unit}</span>
    </label>
  );
  const choice = <T extends string>(label: string, options: readonly T[], value: T, name: (v: T) => string, pick: (v: T) => void) => (
    <div className="flex flex-wrap items-center gap-2" role="group" aria-label={label}>
      <span className="min-w-56">{label}</span>
      {options.map((o) => <Button key={o} size="sm" variant={o === value ? 'default' : 'outline'} aria-pressed={o === value} disabled={busy} onClick={() => pick(o)}>{name(o)}</Button>)}
    </div>
  );
  const tick = (key: 'metricsLoopback' | 'metricsLan' | 'metricsTokenOnLoopback', label: string) => (
    <label className="flex items-center gap-2">
      <input type="checkbox" disabled={busy} checked={draft[key]} onChange={(e) => setDraft({ ...draft, [key]: e.target.checked })} />
      {label}
    </label>
  );
  return (
    <div data-slot="usage-pull-settings" className="space-y-3 text-sm">
      <p data-slot="usage-pull-settings-summary" className="font-medium">{usagePullSettingsSummary(view)}</p>
      <p className="text-xs text-muted-foreground">
        These are the defaults of the usage stats and the usage pull (the API and <code>hopper usage stats</code> and <code>hopper usage pull</code>).
        A query that names a value uses its own.
      </p>
      {choice('Range', RANGE_CHOICES, draft.defaultRange, (r) => RANGE_WORDS[r], (defaultRange) => setDraft({ ...draft, defaultRange }))}
      {choice('Time step', GRAIN_CHOICES, draft.defaultGrain, (g) => g, (defaultGrain) => setDraft({ ...draft, defaultGrain }))}
      {choice('Format', FORMAT_CHOICES, draft.defaultFormat, (f) => f.toUpperCase(), (defaultFormat) => setDraft({ ...draft, defaultFormat }))}
      {number('pageSize', 'Page size', 'rows or events, when a read names no limit')}
      {number('pageMax', 'Most rows a read may ask for', '1 to 100 000')}
      {number('maxBuckets', 'Most buckets', 'a stats query of more is refused')}
      {number('followSeconds', 'Follow interval', 'seconds between pulls of hopper usage pull --follow')}
      <p className="text-xs text-muted-foreground">
        The usage metrics are the usage stats as Prometheus text, at <code>/api/usage/metrics</code>, for a scraper. Across the LAN they still
        need a session, an API token or the metrics token below; an API token with the scope <code>usage:read</code> reads them and changes nothing.
      </p>
      {tick('metricsLoopback', 'Usage metrics on loopback')}
      {tick('metricsTokenOnLoopback', 'On loopback, only with a token or a session')}
      {tick('metricsLan', 'Usage metrics across the LAN')}
      {choice('Usage metrics sum', RANGE_CHOICES, draft.metricsRange, (r) => RANGE_WORDS[r], (metricsRange) => setDraft({ ...draft, metricsRange }))}
      {!checked.ok && <p role="alert" className="text-xs text-destructive">{checked.error}</p>}
      <Button size="sm" disabled={busy || !checked.ok || !checked.patch} onClick={() => void save()}>Save</Button>
    </div>
  );
}

/** Read when shown; keyed by the saved values, so a save starts the form from them. */
export function UsagePullSettingsView() {
  const [view, setView] = useState<UsagePullSettings | null>(null);
  useEffect(() => { get<UsagePullSettings>('/api/usage-pull-settings').then((v) => { if (v?.metrics) setView(v); }, () => {}); }, []);
  return (
    <div className="space-y-4">
      <Panel title="Usage pull" icon={DatabaseZap} className="max-w-3xl">
        {view ? <Form key={JSON.stringify(view)} view={view} onSaved={setView} /> : <p className="text-sm text-muted-foreground">Loading…</p>}
      </Panel>
      <UsageMetricsToken />
      {view && <UsageOtlp view={view} onSaved={setView} />}
      {view && <UsageCollectors view={view} onSaved={setView} />}
      <UsageSinks />
    </div>
  );
}
