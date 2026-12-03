// The waiting room watcher's settings (issue #3026 part 3, design.md "The waiting room watcher"), in Settings → Waiting room,
// an admin's: the autonomy level (off, advisory, auto-promote, auto-reorder), the sweep, overrides of the level for an
// organisation, a repository or a job source, the sources it gardens, the harness and model of its runs, and quiet hours.
// Saved whole to the daemon; the next run reads it.
import { Bot, Plus, Trash2 } from 'lucide-react';
import { useEffect, useState } from 'react';
import { toast } from 'sonner';
import { FIELD } from '@/components/plugin-form';
import { Panel } from '@/components/panel';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { get, post, RoleRefused, SessionRejected } from '@/lib/api';
import { cn } from '@/lib/utils';
import { LEVEL_TEXT, WATCHER_LEVELS, watcherDraftOf, watcherSettingsOf, type WatcherDraft } from '@/model/room-watcher';
import { useHopper } from '@/store';
import { useCanAdmin } from '@/store/selectors';
import type { RoomWatcherSettings, RoomWatcherView, WatcherLevel } from '../../../src/domain/room-watcher.ts';
import type { RoomScope } from '../../../src/domain/waiting-room.ts';

const SCOPE_TEXT: Record<RoomScope, string> = { org: 'organisation', repo: 'repository', source: 'job source' };

function Text({ label, value, onChange, off, placeholder, width = 'w-44' }: { label: string; value: string; onChange: (v: string) => void; off: boolean; placeholder?: string; width?: string }) {
  return (
    <label className="flex flex-wrap items-center gap-2">
      <span className="min-w-56">{label}</span>
      <Input className={cn('h-8', width)} aria-label={label} disabled={off} value={value} placeholder={placeholder} onChange={(e) => onChange(e.target.value)} />
    </label>
  );
}

function Form({ view, onSaved }: { view: RoomWatcherSettings; onSaved: (s: RoomWatcherSettings) => void }) {
  const admin = useCanAdmin();
  const [draft, setDraft] = useState<WatcherDraft>(watcherDraftOf(view));
  const [busy, setBusy] = useState(false);
  const checked = watcherSettingsOf(draft);
  const off = busy || !admin;
  const save = async () => {
    if (!checked.ok) return;
    setBusy(true);
    try {
      onSaved((await post<{ settings: RoomWatcherSettings }>('/ui/api/waiting-room/watcher/settings', checked.settings)).settings);
      toast.success('Waiting room watcher saved');
    } catch (e) {
      if (e instanceof SessionRejected) useHopper.setState({ authed: false, user: null });
      toast.error(e instanceof RoleRefused ? 'Only an admin sets the waiting room watcher' : (e as Error).message);
    }
    setBusy(false);
  };
  const set = (patch: Partial<WatcherDraft>) => setDraft({ ...draft, ...patch });
  const setOverride = (i: number, patch: Partial<WatcherDraft['overrides'][number]>) => set({ overrides: draft.overrides.map((o, n) => (n === i ? { ...o, ...patch } : o)) });
  return (
    <div data-slot="room-watcher-settings" className="space-y-3 text-sm">
      <p className="text-xs text-muted-foreground">
        The watcher tends the waiting room in short runs: on events (a new job, a merged pull request, a job that ends, a change in the room) and on the sweep.
        A run holds no lane while it waits. It never promotes a job tagged to wait or flagged. Each act is in the room log, and a person can confirm or undo it.
      </p>
      <div className="flex flex-wrap items-center gap-2" role="group" aria-label="Autonomy level">
        <span className="min-w-56">Autonomy level</span>
        {WATCHER_LEVELS.map((l) => (
          <Button key={l} size="sm" variant={draft.level === l ? 'default' : 'outline'} aria-pressed={draft.level === l} disabled={off} title={LEVEL_TEXT[l]} onClick={() => set({ level: l })}>{l}</Button>
        ))}
      </div>
      <p className="text-xs text-muted-foreground">{draft.level}: {LEVEL_TEXT[draft.level]}. Each level does all that the levels before it do.</p>
      <Text label="Sweep minutes" value={draft.sweepMinutes} onChange={(v) => set({ sweepMinutes: v })} off={off} width="w-24" />
      <Text label="Sources it gardens" value={draft.sources} onChange={(v) => set({ sources: v })} off={off} placeholder="every source" width="w-72" />
      <Text label="Harness" value={draft.harness} onChange={(v) => set({ harness: v })} off={off} placeholder="as the routing says" />
      <Text label="Model" value={draft.model} onChange={(v) => set({ model: v })} off={off} placeholder="as the routing says" />
      <div className="flex flex-wrap items-center gap-2">
        <span className="min-w-56">Quiet hours (UTC)</span>
        <Input className="h-8 w-24" aria-label="Quiet hours from" placeholder="HH:MM" disabled={off} value={draft.quietFrom} onChange={(e) => set({ quietFrom: e.target.value })} />
        <span>to</span>
        <Input className="h-8 w-24" aria-label="Quiet hours to" placeholder="HH:MM" disabled={off} value={draft.quietTo} onChange={(e) => set({ quietTo: e.target.value })} />
      </div>
      <p className="text-xs text-muted-foreground">Put commas between source names. Empty means every source. In quiet hours the watcher still flags and orders, but it only suggests promotions.</p>
      <div className="space-y-2">
        <p className="font-medium">Level overrides</p>
        <p className="text-xs text-muted-foreground">An override sets the level for an organisation, a repository (owner/name) or a job source. A source's override wins over a repository's, and a repository's over its organisation's.</p>
        {draft.overrides.map((o, i) => (
          <div key={i} data-watcher-override={i} className="flex flex-wrap items-center gap-2 rounded-md border p-2">
            <select aria-label="Override scope" className={cn(FIELD, 'w-36')} disabled={off} value={o.scope} onChange={(e) => setOverride(i, { scope: e.target.value as RoomScope })}>
              {(['org', 'repo', 'source'] as const).map((s) => <option key={s} value={s}>{SCOPE_TEXT[s]}</option>)}
            </select>
            <Input className="h-8 w-44" aria-label="Override name" placeholder={o.scope === 'repo' ? 'owner/name' : 'name'} disabled={off} value={o.name} onChange={(e) => setOverride(i, { name: e.target.value })} />
            <select aria-label="Override level" className={cn(FIELD, 'w-36')} disabled={off} value={o.level} onChange={(e) => setOverride(i, { level: e.target.value as WatcherLevel })}>
              {WATCHER_LEVELS.map((l) => <option key={l} value={l}>{l}</option>)}
            </select>
            <Button size="icon-xs" variant="ghost" aria-label="Remove override" disabled={off} onClick={() => set({ overrides: draft.overrides.filter((_, n) => n !== i) })}><Trash2 /></Button>
          </div>
        ))}
        <Button size="sm" variant="outline" disabled={off} onClick={() => set({ overrides: [...draft.overrides, { scope: 'repo', name: '', level: 'advisory' }] })}><Plus />Add override</Button>
      </div>
      {!checked.ok && <p role="alert" className="text-xs text-destructive">{checked.error}</p>}
      {admin && <Button size="sm" disabled={busy || !checked.ok} onClick={() => void save()}>Save</Button>}
    </div>
  );
}

/** Read when shown; keyed by the saved values, so a save starts the form from them. */
export function RoomWatcherSettingsView() {
  const [settings, setSettings] = useState<RoomWatcherSettings | null>(null);
  useEffect(() => { get<RoomWatcherView>('/api/waiting-room/watcher?limit=1').then((v) => { if (v?.settings && Array.isArray(v.settings.overrides)) setSettings(v.settings); }, () => {}); }, []);
  return (
    <Panel title="Waiting room watcher" icon={Bot} className="max-w-4xl">
      {settings ? <Form key={JSON.stringify(settings)} view={settings} onSaved={setSettings} /> : <p className="text-sm text-muted-foreground">Loading…</p>}
    </Panel>
  );
}
