// The Financials view's routing savings (issue #3020 part 7): each routed job's cost next to the same tokens at its frontier
// model's price, the shadow runs against what ran, and the per-turn choices (a `stage` shadow run's apart, part 9). From GET /api/usage/financials `routing`.
import { Route } from 'lucide-react';
import { Empty, Panel } from '@/components/panel';
import { decimalsOf, money as moneyAt, percent } from '@/model/financials';
import { jobHref } from '@/model/job';
import type { FinancialsView } from '@/model/wire';

/** Per-turn choices by side, then by signal; none: nothing. */
function Turns({ slot, label, t }: { slot: string; label: string; t: FinancialsView['routing']['turns'] | undefined }) {
  if (!t || t.efficient + t.frontier === 0) return null;
  const signals = Object.entries(t.signals).sort((a, b) => b[1] - a[1]);
  return (
    <div data-slot={slot} className="border-t pt-2 tabular-nums">
      {label}: {t.efficient} on the efficient model, {t.frontier} on the frontier model
      <span className="text-muted-foreground"> · {signals.map(([k, n]) => `${k} ${n}`).join(', ')}</span>
    </div>
  );
}

export function RoutingSavingsPanel({ view }: { view: FinancialsView }) {
  const r = view.routing, d = decimalsOf(view);
  const money = (usd: number) => moneyAt(usd, d);
  return (
    <Panel title="Routing savings" icon={Route} count={r.jobs || undefined} bodyClassName="grid gap-2 p-3 text-xs">
      <p className="text-muted-foreground">
        Jobs whose model was chosen by model routing or the routing policy: what they cost, and what the same tokens would have cost on the frontier model at list price.
      </p>
      {r.jobs === 0 ? <Empty>No routed job in this range.</Empty> : <>
        <div data-slot="financials-routing-total" className="tabular-nums">
          {money(r.actualUsd)} spent · {money(r.frontierUsd)} on the frontier model · {r.savingUsd >= 0 ? `saves ${money(r.savingUsd)}` : `costs ${money(-r.savingUsd)} more`}
          {r.savingShare !== undefined && ` (${percent(r.savingShare)})`}
          {r.unpriced > 0 && <span className="text-muted-foreground"> · {r.unpriced} job{r.unpriced === 1 ? '' : 's'} with no known frontier price, left out</span>}
        </div>
        {r.rows.map((j) => (
          <div key={j.jobId} data-slot="financials-routing-job" className="truncate">
            <a href={jobHref(j.jobId)} className="hover:underline">{j.title ?? j.jobId.slice(0, 8)}</a>
            <span className="text-muted-foreground">
              {j.repo ? ` · ${j.repo}` : ''} · on {j.models.join(', ')}: {money(j.actualUsd)} · on {j.frontier}: {j.frontierUsd === undefined ? 'no known price' : `${money(j.frontierUsd)}, saves ${money(j.savingUsd ?? 0)}`}
            </span>
          </div>
        ))}
      </>}
      {r.shadow.length > 0 && <div className="grid gap-1 border-t pt-2">
        <span className="text-muted-foreground">Shadow runs: what another strategy would have chosen. Nothing ran on it.</span>
        {r.shadow.map((s) => (
          <div key={s.strategy} data-slot="financials-routing-shadow" className="tabular-nums">
            <span className="font-mono">{s.strategy}</span>: {s.runs} sampled · {s.same} same model · {s.differ} another model{s.refused > 0 ? ` · ${s.refused} refused by the guardrails` : ''}
            {s.differ > s.unpriced && <span className="text-muted-foreground"> · where it differs: {money(s.actualUsd)} ran, {money(s.wouldUsd)} on its choice</span>}
          </div>
        ))}
      </div>}
      <Turns slot="financials-routing-turns" label="Turns chosen by the stage strategy" t={r.turns} />
      <Turns slot="financials-routing-shadow-turns" label="Turns a stage shadow run would have chosen (nothing ran on them)" t={r.shadowTurns} />
    </Panel>
  );
}
