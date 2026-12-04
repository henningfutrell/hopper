// The waiting room's settings (issue #3025, design.md "The waiting room"), in Settings, an admin's: the default disposition
// (`wait` in the room, or `auto-launch` onto the queue as before), the wait tag's and the hot tag's label names, whether an
// open dependency holds a job, and overrides of the disposition and the label names for an organisation, a repository or a
// job source; the room's order after the room order a person set, and its priority levels (part 4). Saved whole to the daemon and read at the next Decision; a job that runs already is not touched.
// Below it, the waiting room watcher's settings (issue #3026 part 3, room-watcher-settings.tsx).
import { Hourglass, Plus, Trash2 } from 'lucide-react';
import { useEffect, useState } from 'react';
import { toast } from 'sonner';
import { FIELD } from '@/components/plugin-form';
import { Panel } from '@/components/panel';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Switch } from '@/components/ui/switch';
import { get, post, RoleRefused, SessionRejected } from '@/lib/api';
import { cn } from '@/lib/utils';
import { draftOf, settingsOf, type RoomDraft } from '@/model/waiting-room';
import { useHopper } from '@/store';
import { useCanAdmin } from '@/store/selectors';
import { RoomWatcherSettingsView } from '@/views/room-watcher-settings';
import { SignalSettingsView } from '@/views/signal-settings';
import type { RoomScope, WaitingRoomSettings, WaitingRoomView } from '../../../src/domain/waiting-room.ts';

const SCOPE_TEXT: Record<RoomScope, string> = { org: 'organisation', repo: 'repository', source: 'job source' };

function Form({ view, onSaved }: { view: WaitingRoomSettings; onSaved: (s: WaitingRoomSettings) => void }) {
  const admin = useCanAdmin();
  const [draft, setDraft] = useState<RoomDraft>(draftOf(view));
  const [busy, setBusy] = useState(false);
  const checked = settingsOf(draft);
  const off = busy || !admin;
  const save = async () => {
    if (!checked.ok) return;
    setBusy(true);
    try {
      onSaved((await post<{ settings: WaitingRoomSettings }>('/ui/api/waiting-room/settings', checked.settings)).settings);
      toast.success('Waiting room saved');
    } catch (e) {
      if (e instanceof SessionRejected) useHopper.setState({ authed: false, user: null });
      toast.error(e instanceof RoleRefused ? 'Only an admin sets the waiting room' : (e as Error).message);
    }
    setBusy(false);
  };
  const setOverride = (i: number, patch: Partial<RoomDraft['overrides'][number]>) => setDraft({ ...draft, overrides: draft.overrides.map((o, n) => (n === i ? { ...o, ...patch } : o)) });
  return (
    <div data-slot="waiting-room-settings" className="space-y-3 text-sm">
      <p className="text-xs text-muted-foreground">
        With <b>wait</b>, a new job waits in the waiting room until a person releases it, or until it carries the hot tag. With <b>auto-launch</b>, it goes onto
        the queue at once, as before. The wait tag keeps a job in the room in both cases, and it wins over the hot tag. A change applies to the next jobs: a job that runs already is not touched.
      </p>
      <div className="flex flex-wrap items-center gap-2" role="group" aria-label="Default disposition">
        <span className="min-w-56">Default disposition</span>
        {(['wait', 'auto-launch'] as const).map((d) => (
          <Button key={d} size="sm" variant={draft.disposition === d ? 'default' : 'outline'} aria-pressed={draft.disposition === d} disabled={off} onClick={() => setDraft({ ...draft, disposition: d })}>{d}</Button>
        ))}
      </div>
      <label className="flex flex-wrap items-center gap-2">
        <span className="min-w-56">Wait tag labels</span>
        <Input className="h-8 w-72" aria-label="Wait tag labels" disabled={off} value={draft.waitLabels} onChange={(e) => setDraft({ ...draft, waitLabels: e.target.value })} />
      </label>
      <label className="flex flex-wrap items-center gap-2">
        <span className="min-w-56">Hot tag labels</span>
        <Input className="h-8 w-72" aria-label="Hot tag labels" disabled={off} value={draft.hotLabels} onChange={(e) => setDraft({ ...draft, hotLabels: e.target.value })} />
      </label>
      <p className="text-xs text-muted-foreground">Put commas between label names. Labels match without regard to case.</p>
      <label className="flex flex-wrap items-center gap-2">
        <span className="min-w-56">Hold a job while an issue it depends on is open</span>
        <Switch checked={draft.dependencyHolds} disabled={off} aria-label="Dependency holds" onCheckedChange={(on) => setDraft({ ...draft, dependencyHolds: on })} />
      </label>
      <div className="flex flex-wrap items-center gap-2" role="group" aria-label="Room order">
        <span className="min-w-56">After the room order, sort by</span>
        {([['priority', 'priority, then age'], ['oldest', 'age only']] as const).map(([o, text]) => (
          <Button key={o} size="sm" variant={draft.order === o ? 'default' : 'outline'} aria-pressed={draft.order === o} disabled={off} onClick={() => setDraft({ ...draft, order: o })}>{text}</Button>
        ))}
      </div>
      <label className="flex flex-wrap items-center gap-2">
        <span className="min-w-56">Priority levels</span>
        <Input className="h-8 w-72" aria-label="Priority levels" disabled={off} value={draft.priorityLevels} onChange={(e) => setDraft({ ...draft, priorityLevels: e.target.value })} />
      </label>
      <p className="text-xs text-muted-foreground">Each level is a name and its lowest priority (0 to 100), for example <code>high 75, normal 25, low 0</code>. Each job in the room shows its level, and you can filter by it.</p>
      <div className="space-y-2">
        <p className="font-medium">Overrides</p>
        <p className="text-xs text-muted-foreground">An override changes the disposition or the label names for an organisation, a repository (owner/name) or a job source. A source's override wins over a repository's, and a repository's over its organisation's. An empty field keeps the wider setting.</p>
        {draft.overrides.map((o, i) => (
          <div key={i} data-room-override={i} className="flex flex-wrap items-center gap-2 rounded-md border p-2">
            <select aria-label="Scope" className={cn(FIELD, 'w-36')} disabled={off} value={o.scope} onChange={(e) => setOverride(i, { scope: e.target.value as RoomScope })}>
              {(['org', 'repo', 'source'] as const).map((s) => <option key={s} value={s}>{SCOPE_TEXT[s]}</option>)}
            </select>
            <Input className="h-8 w-44" aria-label="Name" placeholder={o.scope === 'repo' ? 'owner/name' : 'name'} disabled={off} value={o.name} onChange={(e) => setOverride(i, { name: e.target.value })} />
            <select aria-label="Disposition" className={cn(FIELD, 'w-32')} disabled={off} value={o.disposition} onChange={(e) => setOverride(i, { disposition: e.target.value as RoomDraft['overrides'][number]['disposition'] })}>
              <option value="">as the default</option><option value="wait">wait</option><option value="auto-launch">auto-launch</option>
            </select>
            <Input className="h-8 w-40" aria-label="Wait labels" placeholder="wait labels" disabled={off} value={o.waitLabels} onChange={(e) => setOverride(i, { waitLabels: e.target.value })} />
            <Input className="h-8 w-40" aria-label="Hot labels" placeholder="hot labels" disabled={off} value={o.hotLabels} onChange={(e) => setOverride(i, { hotLabels: e.target.value })} />
            <Button size="icon-xs" variant="ghost" aria-label="Remove override" disabled={off} onClick={() => setDraft({ ...draft, overrides: draft.overrides.filter((_, n) => n !== i) })}><Trash2 /></Button>
          </div>
        ))}
        <Button size="sm" variant="outline" disabled={off} onClick={() => setDraft({ ...draft, overrides: [...draft.overrides, { scope: 'repo', name: '', disposition: '', waitLabels: '', hotLabels: '' }] })}><Plus />Add override</Button>
      </div>
      {!checked.ok && <p role="alert" className="text-xs text-destructive">{checked.error}</p>}
      {admin && <Button size="sm" disabled={busy || !checked.ok} onClick={() => void save()}>Save</Button>}
    </div>
  );
}

/** Read when shown; keyed by the saved values, so a save starts the form from them. */
export function WaitingRoomSettingsView() {
  const [settings, setSettings] = useState<WaitingRoomSettings | null>(null);
  useEffect(() => { get<WaitingRoomView>('/api/waiting-room').then((v) => { if (v?.settings && Array.isArray(v.settings.overrides)) setSettings(v.settings); }, () => {}); }, []);
  return (
    <div className="space-y-4">
      <Panel title="Waiting room" icon={Hourglass} className="max-w-4xl">
        {settings ? <Form key={JSON.stringify(settings)} view={settings} onSaved={setSettings} /> : <p className="text-sm text-muted-foreground">Loading…</p>}
      </Panel>
      <RoomWatcherSettingsView />
      <SignalSettingsView />
    </div>
  );
}
