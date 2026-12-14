// Job and supporting calls on Usage (issue #3321, design.md "Spend by caller and class"): the last 30 days' spend of job calls
// and of supporting calls apart, with each one's share, then each caller — the part of the hopper or the plugin that made
// the call — with its cost and tokens (GET /api/usage/tokens, by=class and by=caller, read again every five minutes). A call
// whose provider reported no use reads "unknown", never zero. Counts only. Read only.
import { useCallback, useState } from 'react';
import { Split } from 'lucide-react';
import { Empty, Panel } from '@/components/panel';
import { usePoll } from '@/hooks/use-poll';
import { get } from '@/lib/api';
import { callerName, CLASS_NAMES, shareOf, spendLine } from '@/model/call-spend';
import type { TokenRollupRow, TokenTotals } from '@/model/wire';

const DAYS = 30;
const DAY = 86_400_000;

interface ByGroup { total: TokenTotals; groups: TokenRollupRow[] }

export function UsageCallersPanel() {
  const [data, setData] = useState<{ classes: ByGroup; callers: ByGroup } | null>(null);
  const since = new Date(Date.parse(`${new Date().toISOString().slice(0, 10)}T00:00:00.000Z`) - (DAYS - 1) * DAY).toISOString().slice(0, 10);
  const load = useCallback(async () => {
    const [classes, callers] = await Promise.all(['class', 'caller'].map((by) => get<ByGroup>(`/api/usage/tokens?${new URLSearchParams({ by, since })}`)));
    if (classes?.groups && callers?.groups) setData({ classes, callers });
  }, [since]);
  usePoll(load, 5 * 60_000);
  return (
    <Panel title="Job and supporting calls" icon={Split} bodyClassName="space-y-2 p-3 text-sm">
      {!data ? <Empty>Loading…</Empty> : data.callers.groups.length === 0 ? <Empty>No calls in the last {DAYS} days.</Empty> : (
        <>
          <div className="grid gap-0.5" data-slot="usage-classes">
            {data.classes.groups.map((c) => (
              <div key={c.key} data-slot="usage-class"><span className="font-medium">{CLASS_NAMES[c.key] ?? c.key}</span>: {spendLine(c)} · {shareOf(c, data.classes.total)} of the cost</div>
            ))}
          </div>
          <div className="grid gap-0.5 text-xs" data-slot="usage-callers">
            {data.callers.groups.map((g) => (
              <div key={g.key} data-slot="usage-caller"><span className="font-mono">{callerName(g.key)}</span>: {spendLine(g)}</div>
            ))}
          </div>
          <p className="text-xs text-muted-foreground">The last {DAYS} days, list-price equivalent. A supporting call is a call the hopper made around the jobs; watcher runs and conductor turns count as supporting.</p>
        </>
      )}
    </Panel>
  );
}
