// The Dashboard's Financials panel (issue #3022 part 2): this month so far — GET /api/usage/financials, read again every
// five minutes —, its change against last month, the run-rate forecast to the month's end with its inputs on hover, and the
// repositories that spent most. It links to the Financials view (#usage/financials). An estimate at list price. Counts only.
// Part 14: this month's subscription seats, how many idle and heavy, the thresholds on hover.
import { Landmark } from 'lucide-react';
import { useCallback, useState } from 'react';
import { Empty, Panel } from '@/components/panel';
import { usePoll } from '@/hooks/use-poll';
import { get } from '@/lib/api';
import { changeText, cost, moneyOf, financialsPath, forecastTitle, money, percent } from '@/model/financials';
import { seatCountText, seatCountTitle } from '@/model/financials-value';
import type { FinancialsView } from '@/model/wire';

/** How many repositories the panel lists. */
const TOP = 3;

export function FinancialsPanel() {
  const [view, setView] = useState<FinancialsView | null>(null);
  const load = useCallback(() => get<FinancialsView>(financialsPath({ range: 'month', by: 'repo' })).then((v) => { if (Array.isArray(v?.rows)) setView(v); }), []);
  usePoll(load, 5 * 60_000);
  const open = <a data-slot="financials-panel-open" href="#usage/financials" className="text-xs text-muted-foreground hover:underline">Open Financials</a>;
  const seats = view && seatCountText(view.value);
  const seatLine = seats && view ? <div data-slot="financials-panel-seats" title={seatCountTitle(view.value.thresholds)} className="text-xs text-muted-foreground underline decoration-dotted">{seats}</div> : null;
  return (
    <Panel title="Financials" icon={Landmark} count="this month" action={open}>
      {view === null ? <Empty>Loading…</Empty> : view.total.tokens === 0 ? <><Empty>No token use this month yet.</Empty>{seatLine}</> : (
        <div className="grid gap-2 text-sm">
          <div data-slot="financials-panel-total">
            <span className="text-base font-medium">{cost(view.total, moneyOf(view))}</span> estimated so far · {changeText(view.total.change)} against {money(view.total.previousCostUsd, moneyOf(view))} last month
          </div>
          <div data-slot="financials-panel-forecast" title={forecastTitle(view.total.forecast, moneyOf(view))} className="text-xs text-muted-foreground underline decoration-dotted">
            Forecast to the month&apos;s end: {money(view.total.forecast.forecastUsd, moneyOf(view))}
          </div>
          {view.rows.slice(0, TOP).map((r) => (
            <div key={r.key} data-slot="financials-panel-row" className="flex gap-2 text-xs">
              <span className="min-w-0 truncate font-mono">{r.key}</span><span className="ml-auto tabular-nums">{cost(r, moneyOf(view))}</span>
              <span className="w-10 text-right text-muted-foreground tabular-nums">{percent(r.share)}</span>
            </div>
          ))}
          {seatLine}
        </div>
      )}
    </Panel>
  );
}
