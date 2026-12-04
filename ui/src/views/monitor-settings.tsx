// Settings → Monitors (issue #3175 part 7), an admin's: the wake-on-change monitors' settings — each kind on or off, the longest
// time between checks, the deadline and what the hopper does at it — for all the user's work, and a line for each job source,
// org or repository of its own. Saved to the daemon and read at the next check, with no restart. Part 8: each kind's changes
// that wake a job. Part 9: whether a change that wakes a job is kept as a Signal.
import { Eye, Info } from 'lucide-react';
import { useEffect, useState } from 'react';
import { toast } from 'sonner';
import { Panel } from '@/components/panel';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Switch } from '@/components/ui/switch';
import { Textarea } from '@/components/ui/textarea';
import { get, post, RoleRefused, SessionRejected } from '@/lib/api';
import { formatScopes, isMonitorSettingsView, MONITOR_BOUND_TEXT, MONITOR_CHANGE_TEXT, MONITOR_KIND_LABEL, MONITOR_SIGNALS_TEXT, MONITORS_NOTE, monitorsSummary, parseScopes, type MonitorSettingsView } from '@/model/monitor-settings';
import { useHopper } from '@/store';
import type { MonitorBoundAction, MonitorSet, MonitorSettings } from '../../../src/domain/monitor-settings.ts';
import type { MonitorSource } from '../../../src/domain/monitors.ts';
import { CHANGE_KINDS, MONITOR_CHANGES, type ChangeKind } from '../../../src/domain/monitor-changes.ts';

const numberOr = (text: string): number | undefined => (text.trim() === '' ? undefined : Number(text));

/** Read when shown; an answer without its settings is refused, never read as the defaults. */
export function MonitorSettingsPanel() {
  const [view, setView] = useState<MonitorSettingsView | null>(null);
  const [lines, setLines] = useState('');
  const [busy, setBusy] = useState(false);
  const show = (v: MonitorSettingsView) => { setView(v); setLines(formatScopes(v.settings)); };
  useEffect(() => { get<unknown>('/api/monitor-settings').then((v) => { if (isMonitorSettingsView(v)) show(v); }, () => {}); }, []);
  const save = async (next: MonitorSettings) => {
    setBusy(true);
    try {
      show(await post<MonitorSettingsView>('/ui/api/monitor-settings', next));
      toast.success('Monitor settings saved');
    } catch (e) {
      if (e instanceof SessionRejected) useHopper.setState({ authed: false, user: null });
      toast.error(e instanceof RoleRefused ? 'Only an admin changes the monitor settings' : (e as Error).message);
    }
    setBusy(false);
  };
  if (!view) return <Panel title="Monitors" icon={Eye} className="max-w-3xl"><p className="text-sm text-muted-foreground">Loading…</p></Panel>;
  const all = view.settings.all;
  const setAll = (patch: Partial<MonitorSet>) => {
    const next: MonitorSet = { ...all, ...patch };
    for (const k of Object.keys(next) as (keyof MonitorSet)[]) if (next[k] === undefined) delete next[k];
    void save({ ...view.settings, all: next });
  };
  const setKind = (k: MonitorSource, on: boolean) => setAll({ kinds: { ...all.kinds, [k]: on } });
  /** A change of kind `k` ticked or not: every change ticked again is the default, so the kind's entry goes. */
  const setChange = (k: ChangeKind, key: string, wakes: boolean) => {
    const now = view.effective.changes[k].wakeOn;
    const next = (MONITOR_CHANGES[k] as readonly string[]).filter((c) => (c === key ? wakes : now.includes(c)));
    const changes = { ...all.changes, [k]: next };
    if (next.length === MONITOR_CHANGES[k].length) delete changes[k];
    setAll({ changes: Object.keys(changes).length > 0 ? changes : undefined });
  };
  const parsed = parseScopes(lines);
  return (
    <Panel title="Monitors" icon={Eye} className="max-w-3xl">
      <div data-slot="monitor-settings" className="space-y-3 text-sm">
        <p role="note" className="flex gap-2 rounded-md border p-3 text-xs text-muted-foreground"><Info className="size-4 shrink-0" />{MONITORS_NOTE}</p>
        <p data-slot="monitor-settings-summary" className="font-medium">{monitorsSummary(view.effective)}</p>
        <fieldset className="space-y-1">
          <legend className="font-medium">All your work</legend>
          {(Object.keys(MONITOR_KIND_LABEL) as MonitorSource[]).map((k) => (
            <label key={k} className="flex items-center gap-2">
              <Switch checked={view.effective.kinds[k].on} disabled={busy} aria-label={MONITOR_KIND_LABEL[k]} onCheckedChange={(on) => setKind(k, on)} />
              {MONITOR_KIND_LABEL[k]}
            </label>
          ))}
        </fieldset>
        <fieldset data-slot="monitor-changes" className="space-y-1">
          <legend className="font-medium">The changes that wake a job</legend>
          <span className="block text-xs text-muted-foreground">A change not ticked moves the monitor's mark and wakes no job. The end of what it watches (merged, closed, gone) always wakes it. A Signal has one change only, a new Signal.</span>
          {CHANGE_KINDS.map((k) => (
            <div key={k} className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs">
              <span className="w-32 shrink-0">{MONITOR_KIND_LABEL[k].split(' (')[0]}</span>
              {MONITOR_CHANGES[k].map((c) => (
                <label key={c} className="flex items-center gap-1">
                  <input type="checkbox" checked={view.effective.changes[k].wakeOn.includes(c)} disabled={busy} aria-label={`${MONITOR_KIND_LABEL[k].split(' (')[0]}: ${MONITOR_CHANGE_TEXT[k][c]}`}
                    onChange={(e) => setChange(k, c, e.target.checked)} />
                  {MONITOR_CHANGE_TEXT[k][c]}
                </label>
              ))}
            </div>
          ))}
        </fieldset>
        <label data-slot="monitor-signals" className="flex items-center gap-2 text-xs">
          <Switch checked={view.effective.signals.on} disabled={busy} aria-label="Keep each change that wakes a job as a Signal" onCheckedChange={(on) => setAll({ signals: on })} />
          {MONITOR_SIGNALS_TEXT} A job that waits on that Signal wakes too. Off: no Signal.
        </label>
        <div className="flex flex-wrap gap-3 text-xs">
          <label className="flex items-center gap-2">Longest time between checks (minutes)
            <Input aria-label="Longest time between checks" type="number" min={1} max={1440} className="w-24" defaultValue={all.everyMinutes ?? ''} disabled={busy}
              onBlur={(e) => { const n = numberOr(e.target.value); if (n !== all.everyMinutes) setAll({ everyMinutes: n }); }} placeholder="default" />
          </label>
          <label className="flex items-center gap-2">Deadline (hours)
            <Input aria-label="Deadline" type="number" min={1} max={168} className="w-24" defaultValue={all.deadlineHours ?? ''} disabled={busy}
              onBlur={(e) => { const n = numberOr(e.target.value); if (n !== all.deadlineHours) setAll({ deadlineHours: n }); }} placeholder="24" />
          </label>
          <label className="flex items-center gap-2">At the deadline
            <select aria-label="At the deadline" value={all.atBound ?? ''} disabled={busy} className="rounded-md border bg-background px-2 py-1"
              onChange={(e) => setAll({ atBound: (e.target.value || undefined) as MonitorBoundAction | undefined })}>
              <option value="">as the default (overdue)</option>
              {(Object.keys(MONITOR_BOUND_TEXT) as MonitorBoundAction[]).map((b) => <option key={b} value={b}>{MONITOR_BOUND_TEXT[b]}</option>)}
            </select>
          </label>
        </div>
        <label className="block space-y-1">
          <span className="font-medium">Job sources, orgs and repositories of their own</span>
          <span className="block text-xs text-muted-foreground">A line each, for example <code>repo octo/tools off:deployment every:10 deadline:6 bound:end wake:pull_request=review,checks_failed signals:on</code>. The repository wins over its org, the org over the job source, and the job source over all your work.</span>
          <Textarea aria-label="Scopes of their own" rows={5} value={lines} disabled={busy} onChange={(e) => setLines(e.target.value)} className="font-mono text-xs" />
        </label>
        {'error' in parsed && <p role="alert" className="text-xs text-destructive">{parsed.error}</p>}
        <Button size="sm" disabled={busy || 'error' in parsed || lines === formatScopes(view.settings)}
          onClick={() => { if (!('error' in parsed)) void save({ ...view.settings, ...parsed }); }}>Save the scopes</Button>
      </div>
    </Panel>
  );
}
