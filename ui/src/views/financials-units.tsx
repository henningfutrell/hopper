// The Financials view's work units (issue #3022 part 11): each unit of work an admin named in Settings → Financials — a pull
// request merged, a job finished, an issue closed, maybe of some kinds of work —, its median and worst decile cost per unit
// in the range, how many were done and their cost, the inputs on hover. From GET /api/usage/financials `workUnits`.
import { Ruler } from 'lucide-react';
import { Empty, Panel } from '@/components/panel';
import { moneyOf } from '@/model/financials';
import { workUnitLine, workUnitTitle } from '@/model/financials-units';
import type { FinancialsView } from '@/model/wire';

export function WorkUnitsPanel({ view }: { view: FinancialsView }) {
  const units = view.workUnits;
  if (!units) return null;
  const d = moneyOf(view);
  return (
    <Panel title="Work units" icon={Ruler} bodyClassName="grid gap-1 p-3 text-xs">
      <p className="text-muted-foreground">The cost of each unit of work done in the range: every token of the jobs that did it, at any time. Hover a unit to see its inputs.</p>
      {units.length === 0 ? <Empty>No work units yet. An admin names them in Settings, Financials.</Empty> : units.map((u) => (
        <div key={u.name} data-slot="financials-work-unit" title={workUnitTitle(u, d)} className="underline decoration-dotted">{workUnitLine(u, d)}</div>
      ))}
    </Panel>
  );
}
