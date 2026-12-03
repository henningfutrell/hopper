// The Financials view's reasoning share (issue #3022 part 7): each model's reasoning tokens as a share of its output
// tokens, against the period before, a reasoning shift marked and its why listed, the inputs on hover. From GET
// /api/usage/financials `reasoning`, read from the usage events (issue #3019) with the query's filters. The thresholds are
// set in Settings → Financials.
import { Brain } from 'lucide-react';
import { Empty, Panel } from '@/components/panel';
import { reasoningLine, reasoningTitle } from '@/model/financials-reasoning';
import type { FinancialsView } from '@/model/wire';

export function ReasoningSharePanel({ view }: { view: FinancialsView }) {
  const r = view.reasoning;
  if (!r) return null;
  const shifted = new Set(r.shifts.map((s) => s.model));
  return (
    <Panel title="Reasoning share" icon={Brain} count={r.shifts.length || undefined} bodyClassName="grid gap-1 p-3 text-xs">
      <p className="text-muted-foreground">
        Each model&apos;s reasoning tokens as a share of its output tokens, against the period before. A sharp rise often comes after a model, harness or hopper update.
        Hover a model to see the counts.
      </p>
      {!r.metered ? <Empty>No usage events in this range or the period before. Only metered harnesses report reasoning tokens.</Empty> : r.rows.map((row) => (
        <div key={row.model} data-slot="financials-reasoning" data-shift={String(shifted.has(row.model))} title={reasoningTitle(row, r.thresholds)}
          className={shifted.has(row.model) ? 'font-medium' : undefined}>
          {reasoningLine(row, shifted.has(row.model))}
        </div>
      ))}
      {r.shifts.length > 0 && <div className="grid gap-1 border-t pt-2">
        {r.shifts.map((s) => <div key={s.model} data-slot="financials-reasoning-shift"><span className="font-mono">{s.model}</span>: {s.why}</div>)}
      </div>}
    </Panel>
  );
}
