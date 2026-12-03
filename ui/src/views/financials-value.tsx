// The Financials view's subscription value (issue #3022 part 6): each subscription seat's month against its seat fee, idle
// seats first and heavy seats marked, the pace value's inputs on hover; then each account billed by its tokens. From GET
// /api/usage/financials `value`, of every account whatever the filters. The seat fees are set in Settings → Prices and
// billing, the idle and heavy thresholds in Settings → Financials.
import { Armchair } from 'lucide-react';
import { Empty, Panel } from '@/components/panel';
import { decimalsOf } from '@/model/financials';
import { billedLine, seatLine, seatTitle } from '@/model/financials-value';
import type { FinancialsView } from '@/model/wire';

export function SubscriptionValuePanel({ view }: { view: FinancialsView }) {
  const v = view.value, d = decimalsOf(view);
  if (!v) return null;
  const count = v.idle + v.heavy;
  return (
    <Panel title="Subscription value" icon={Armchair} count={count || undefined} bodyClassName="grid gap-1 p-3 text-xs">
      <p className="text-muted-foreground">
        Each subscription seat&apos;s list-price equivalent against its seat fee, per month, for every account whatever the filters. A seat is idle or heavy by its
        value at the month&apos;s pace. Hover a seat to see how it is computed.
      </p>
      {v.seats.length === 0 ? <Empty>No subscription seat in these months.</Empty> : v.seats.map((s) => (
        <div key={`${s.month} ${s.account}`} data-slot="financials-seat" data-use={s.use ?? 'none'} title={seatTitle(s, d, v.thresholds)}
          className={s.use === 'idle' ? 'text-muted-foreground' : s.use === 'heavy' ? 'font-medium' : undefined}>
          <span className="tabular-nums">{s.month}</span> · <span className="font-mono">{s.account}</span>: {seatLine(s, d)}
        </div>
      ))}
      {v.billed.length > 0 && <div className="grid gap-1 border-t pt-2">
        <span className="text-muted-foreground">Accounts billed by their tokens</span>
        {v.billed.map((b) => (
          <div key={`${b.month} ${b.account}`} data-slot="financials-billed-account">
            <span className="tabular-nums">{b.month}</span> · <span className="font-mono">{b.account}</span>: {billedLine(b, d)}
          </div>
        ))}
      </div>}
    </Panel>
  );
}
