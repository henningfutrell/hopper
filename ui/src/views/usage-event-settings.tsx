// The usage event settings (issue #3019, part 3), in Settings, an admin's: the harnesses whose model calls are kept as usage
// events, how many days an event is kept, and the harnesses whose jobs export to the usage receiver (part 4) or call their models through the model proxy (issue #3108). Saved to the daemon (POST /ui/api/usage/event-settings) and read at each keep
// of a job's token use, without a restart. A shorter retention drops the older events at once.
import { Activity } from 'lucide-react';
import { useEffect, useState } from 'react';
import { toast } from 'sonner';
import { Panel } from '@/components/panel';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { get, post, RoleRefused, SessionRejected } from '@/lib/api';
import { HARNESS_LIST, harnessName, PROXY_LIST, RECEIVER_LIST, usageEventSettingsPatch, type UsageEventSettingsDraft } from '@/model/usage-events';
import type { UsageEventSettings } from '@/model/wire';
import { useHopper } from '@/store';

/** The settings as read: with the harnesses Settings lists (part 7: the built-ins' and each executor plugin's). */
type View = UsageEventSettings & { harnesses: string[] };

function Form({ view, onSaved }: { view: View; onSaved: (v: View) => void }) {
  const [draft, setDraft] = useState<UsageEventSettingsDraft>({ off: [...view.off], retentionDays: String(view.retentionDays), receiver: [...view.receiver], proxy: [...view.proxy] });
  const [busy, setBusy] = useState(false);
  const checked = usageEventSettingsPatch(view, draft, view.harnesses);
  const save = async () => {
    if (!checked.ok || !checked.patch) return;
    setBusy(true);
    try {
      const saved = await post<UsageEventSettings & { pruned: number }>('/ui/api/usage/event-settings', checked.patch);
      onSaved({ off: saved.off, retentionDays: saved.retentionDays, receiver: saved.receiver, proxy: saved.proxy, harnesses: view.harnesses });
      toast.success(saved.pruned > 0 ? `Usage event settings saved: ${saved.pruned} older events removed` : 'Usage event settings saved');
    } catch (e) {
      if (e instanceof SessionRejected) useHopper.setState({ authed: false, user: null });
      toast.error(e instanceof RoleRefused ? 'Only an admin changes the usage event settings' : (e as Error).message);
    }
    setBusy(false);
  };
  return (
    <div data-slot="usage-event-settings" className="space-y-3 text-sm">
      <p className="text-xs text-muted-foreground">
        The hopper keeps one usage event for each model call of a job: its model, tokens, cost and time. It reads them from what each agent CLI already
        writes. It calls no model itself, and it keeps no prompt or answer text. When you turn a harness off, the hopper keeps no new events for it, and
        its jobs show as unmetered. The token ledger still counts them.
      </p>
      {view.harnesses.map((h) => (
        <label key={h} className="flex items-center gap-2">
          <input type="checkbox" data-slot="usage-event-harness" aria-label={harnessName(h)} disabled={busy} checked={!draft.off.includes(h)}
            onChange={(e) => setDraft({ ...draft, off: e.target.checked ? draft.off.filter((x) => x !== h) : [...draft.off, h] })} />
          <span>{harnessName(h)}</span>
        </label>
      ))}
      <label className="flex flex-wrap items-center gap-2">
        <span className="min-w-56">Keep usage events for</span>
        <Input className="h-8 w-24" inputMode="numeric" aria-label="Retention in days" disabled={busy} value={draft.retentionDays} onChange={(e) => setDraft({ ...draft, retentionDays: e.target.value })} />
        <span className="text-xs text-muted-foreground">days</span>
      </label>
      <p className="text-xs text-muted-foreground">
        The usage receiver keeps each model call as it happens, not at the next checkpoint. A job's agent CLI sends its own telemetry to the hopper with
        the job's token. The hopper turns off prompt and response text in that telemetry. It starts with the next job.
      </p>
      {RECEIVER_LIST.map((h) => (
        <label key={h} className="flex items-center gap-2">
          <input type="checkbox" data-slot="usage-event-receiver" aria-label={`Usage receiver for ${harnessName(h)}`} disabled={busy} checked={draft.receiver.includes(h)}
            onChange={(e) => setDraft({ ...draft, receiver: e.target.checked ? [...draft.receiver, h] : draft.receiver.filter((x) => x !== h) })} />
          <span>Usage receiver for {harnessName(h)}</span>
        </label>
      ))}
      <p className="text-xs text-muted-foreground">
        The model proxy sends a job's model calls through the hopper, to read the model that served each call. It is for an agent CLI that does not say
        it. The CLI's own API key goes through unchanged, and the hopper keeps no key. It carries API keys only, never a subscription sign-in, and only to
        a host on the job's egress allowlist. It starts with the next job.
      </p>
      {PROXY_LIST.map((h) => (
        <label key={h} className="flex items-center gap-2">
          <input type="checkbox" data-slot="usage-event-proxy" aria-label={`Model proxy for ${harnessName(h)}`} disabled={busy} checked={draft.proxy.includes(h)}
            onChange={(e) => setDraft({ ...draft, proxy: e.target.checked ? [...draft.proxy, h] : draft.proxy.filter((x) => x !== h) })} />
          <span>Model proxy for {harnessName(h)}</span>
        </label>
      ))}
      {!checked.ok && <p role="alert" className="text-xs text-destructive">{checked.error}</p>}
      <Button size="sm" disabled={busy || !checked.ok || !checked.patch} onClick={() => void save()}>Save</Button>
    </div>
  );
}

/** Read when shown; keyed by the saved values, so a save starts the form from them. */
export function UsageEventSettingsView() {
  const [view, setView] = useState<View | null>(null);
  useEffect(() => {
    get<Partial<View>>('/api/usage/event-settings').then((v) => {
      if (Array.isArray(v?.off) && typeof v.retentionDays === 'number') setView({ off: v.off, retentionDays: v.retentionDays, receiver: Array.isArray(v.receiver) ? v.receiver : [], proxy: Array.isArray(v.proxy) ? v.proxy : [], harnesses: Array.isArray(v.harnesses) ? v.harnesses : [...HARNESS_LIST, ...v.off.filter((h) => !HARNESS_LIST.includes(h))] });
    }, () => {});
  }, []);
  return (
    <Panel title="Usage events" icon={Activity} className="max-w-3xl">
      {view ? <Form key={JSON.stringify(view)} view={view} onSaved={setView} /> : <p className="text-sm text-muted-foreground">Loading…</p>}
    </Panel>
  );
}
