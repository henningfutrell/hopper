// The health list settings (issue #3341), in Settings, an admin's: which sources count, from how many failures an item is
// critical, how long a cleared item stays listed, and how far back the records are read. Saved to the daemon
// (POST /ui/api/red-settings) and read at each ask of the list, without a restart.
import { HeartPulse } from 'lucide-react';
import { useEffect, useState } from 'react';
import { toast } from 'sonner';
import { Panel } from '@/components/panel';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { get, post, RoleRefused, SessionRejected } from '@/lib/api';
import { RED_SOURCE_LABEL, RED_SOURCES, redSettingsPatch, type RedSettings, type RedSource } from '@/model/red';
import { useHopper } from '@/store';

function Form({ view, onSaved }: { view: RedSettings; onSaved: (v: RedSettings) => void }) {
  const [draft, setDraft] = useState({ off: view.off, criticalAt: String(view.criticalAt), clearedMinutes: String(view.clearedMinutes), windowHours: String(view.windowHours) });
  const [busy, setBusy] = useState(false);
  const checked = redSettingsPatch(view, draft);
  const toggle = (s: RedSource, on: boolean) => setDraft({ ...draft, off: on ? draft.off.filter((x) => x !== s) : [...draft.off, s] });
  const save = async () => {
    if (!checked.ok || !checked.patch) return;
    setBusy(true);
    try {
      onSaved(await post<RedSettings>('/ui/api/red-settings', checked.patch));
      toast.success('Health list settings saved');
    } catch (e) {
      if (e instanceof SessionRejected) useHopper.setState({ authed: false, user: null });
      toast.error(e instanceof RoleRefused ? 'Only an admin changes the health list settings' : (e as Error).message);
    }
    setBusy(false);
  };
  const number = (label: string, key: 'criticalAt' | 'clearedMinutes' | 'windowHours', unit: string) => (
    <label className="flex flex-wrap items-center gap-2">
      <span className="min-w-56">{label}</span>
      <Input className="h-8 w-24" inputMode="numeric" aria-label={label} disabled={busy} value={draft[key]} onChange={(e) => setDraft({ ...draft, [key]: e.target.value })} />
      <span className="text-xs text-muted-foreground">{unit}</span>
    </label>
  );
  return (
    <div data-slot="red-settings" className="space-y-3 text-sm">
      <p className="text-xs text-muted-foreground">
        The Health page, the banner and <code>hopper red</code> list each part of the hopper that is red now, with a likely cause and a fix. An item clears
        itself when its part works again. <a className="underline" href="#health">Open the Health page</a>
      </p>
      <fieldset className="grid gap-1 sm:grid-cols-2">
        <legend className="mb-1 text-xs text-muted-foreground">The sources that count</legend>
        {RED_SOURCES.map((s) => (
          <label key={s} className="flex items-center gap-2">
            <input type="checkbox" aria-label={RED_SOURCE_LABEL[s]} disabled={busy} checked={!draft.off.includes(s)} onChange={(e) => toggle(s, e.target.checked)} />
            <span>{RED_SOURCE_LABEL[s]}</span>
          </label>
        ))}
      </fieldset>
      {number('Critical from', 'criticalAt', 'failures of one part and cause')}
      {number('Keep cleared items for', 'clearedMinutes', 'minutes. 0: a cleared item leaves the list at once.')}
      {number('Read back', 'windowHours', 'hours of agent calls and events')}
      {!checked.ok && <p role="alert" className="text-xs text-destructive">{checked.error}</p>}
      <Button size="sm" disabled={busy || !checked.ok || !checked.patch} onClick={() => void save()}>Save</Button>
    </div>
  );
}

/** Read when shown; keyed by the saved values, so a save starts the form from them. */
export function RedSettingsView() {
  const [view, setView] = useState<RedSettings | null>(null);
  useEffect(() => {
    get<Partial<RedSettings>>('/api/red-settings').then((v) => {
      if (Array.isArray(v?.off) && typeof v.criticalAt === 'number' && typeof v.clearedMinutes === 'number' && typeof v.windowHours === 'number') setView({ off: v.off, criticalAt: v.criticalAt, clearedMinutes: v.clearedMinutes, windowHours: v.windowHours });
    }, () => {});
  }, []);
  return (
    <Panel title="Health list" icon={HeartPulse} className="max-w-3xl">
      {view ? <Form key={JSON.stringify(view)} view={view} onSaved={setView} /> : <p className="text-sm text-muted-foreground">Loading…</p>}
    </Panel>
  );
}
