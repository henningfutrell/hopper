// Settings → Usage data (issue #3501): the settings that were on the Usage view, so that view only shows usage. How long the
// usage history is kept (issue #385), the Claude Analytics API key daily usage is read with (issue #3311,
// usage-analytics-key.tsx), and the memory alert (issue #868). Each an admin's to change.
import { useEffect, useState } from 'react';
import { History, MemoryStick } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Empty, Panel } from '@/components/panel';
import { get } from '@/lib/api';
import { allows } from '@/model/roles';
import type { MachineHistory, MemoryAlert, UsageHistory } from '@/model/wire';
import { act, refreshUsage, useHopper } from '@/store';
import { usePoll } from '@/hooks/use-poll';
import { AnalyticsKeyPanel } from './usage-analytics-key';

/** How many days the usage graph's samples are kept; older ones are deleted, at once when it is lowered. */
function HistoryRetention() {
  const canSet = useHopper((s) => allows(s.user, 'admin'));
  const [days, setDays] = useState<number | null>(null);
  const [draft, setDraft] = useState('');
  useEffect(() => {
    get<UsageHistory>('/api/usage/history?range=24h').then((h) => { setDays(h.retentionDays); setDraft(String(h.retentionDays)); }, () => {});
  }, []);
  const n = Number(draft);
  const valid = Number.isInteger(n) && n >= 1;
  const save = async (e: React.FormEvent) => {
    e.preventDefault();
    if (valid && await act('/ui/api/usage-history/retention', { days: n }, `Usage history kept for ${n} ${n === 1 ? 'day' : 'days'}`)) setDays(n);
  };
  return (
    <Panel title="Usage history" icon={History} fold="usage.history" bodyClassName="space-y-2">
      <p className="text-xs text-muted-foreground">
        Every reading of every usage source is kept, for the Dashboard's usage graph. Readings older than this are deleted.
      </p>
      {days === null ? <Empty>loading</Empty> : (
        <form className="flex items-center gap-2 text-sm" onSubmit={save}>
          <label htmlFor="history-retention">Keep for</label>
          <Input id="history-retention" type="number" min={1} step={1} inputMode="numeric" className="h-8 w-24" value={draft} disabled={!canSet}
            onChange={(e) => setDraft(e.target.value)} />
          <span>days</span>
          {canSet && <Button type="submit" size="sm" variant="secondary" disabled={!valid || n === days}>Save</Button>}
        </form>
      )}
    </Panel>
  );
}

const GB = 1e9;

/**
 * The memory alert (issue #868): a person is told when a machine's free memory stays under a threshold — Windows' own for
 * a WSL machine, else memory available. Off until an admin sets it.
 */
function MemoryAlertPanel() {
  const canSet = useHopper((s) => allows(s.user, 'admin'));
  const [alert, setAlert] = useState<MemoryAlert | null | undefined>(undefined);
  const [gbDraft, setGbDraft] = useState('');
  const [minDraft, setMinDraft] = useState('');
  const show = (a: MemoryAlert | null) => { setAlert(a); setGbDraft(a ? String(a.freeBytes / GB) : '5'); setMinDraft(a ? String(a.minutes) : '5'); };
  useEffect(() => {
    get<MachineHistory>('/api/machines/history?range=24h').then((h) => show(h.memoryAlert ?? null), () => {});
  }, []);
  const gb = Number(gbDraft);
  const minutes = Number(minDraft);
  const valid = gb > 0 && Number.isInteger(minutes) && minutes >= 0 && minutes <= 1440;
  const save = async (next: MemoryAlert | null) => {
    const done = next ? `Memory alert under ${next.freeBytes / GB} GB free for ${next.minutes} min` : 'Memory alert off';
    if (await act('/ui/api/machines/memory-alert', { alert: next }, done)) show(next);
  };
  return (
    <Panel title="Memory alert" icon={MemoryStick} fold="usage.memory-alert" bodyClassName="space-y-2">
      <p className="text-xs text-muted-foreground">
        Tells you (webhooks and notifiers) when a machine's free memory stays low. On a machine in WSL, this is the free memory of Windows,
        not of the Linux VM: the VM keeps its page cache, which Windows cannot use.
      </p>
      {alert === undefined ? <Empty>loading</Empty> : (
        <form className="flex flex-wrap items-center gap-2 text-sm" onSubmit={(e) => { e.preventDefault(); if (valid) void save({ freeBytes: Math.round(gb * GB), minutes }); }}>
          <label htmlFor="memory-alert-gb">Under</label>
          <Input id="memory-alert-gb" type="number" min={0.1} step={0.1} inputMode="decimal" className="h-8 w-20" value={gbDraft} disabled={!canSet}
            onChange={(e) => setGbDraft(e.target.value)} />
          <label htmlFor="memory-alert-min">GB free for</label>
          <Input id="memory-alert-min" type="number" min={0} max={1440} step={1} inputMode="numeric" className="h-8 w-20" value={minDraft} disabled={!canSet}
            onChange={(e) => setMinDraft(e.target.value)} />
          <span>min</span>
          {canSet && <Button type="submit" size="sm" variant="secondary" disabled={!valid}>{alert ? 'Save' : 'Turn on'}</Button>}
          {canSet && alert && <Button type="button" size="sm" variant="ghost" onClick={() => void save(null)}>Turn off</Button>}
          {!alert && <span className="text-xs text-muted-foreground">off</span>}
        </form>
      )}
    </Panel>
  );
}

export function UsageDataSettings() {
  const usage = useHopper((s) => s.usage);
  usePoll(refreshUsage, 30_000);
  return (
    <div className="max-w-3xl space-y-3">
      <HistoryRetention />
      {usage && <AnalyticsKeyPanel usage={usage} />}
      <MemoryAlertPanel />
    </div>
  );
}
