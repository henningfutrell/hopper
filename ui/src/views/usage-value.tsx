// Value metrics on Usage (issue #3021 part 4, design.md "Value metrics"): each billing mode of the newest month in one line,
// and each account's month — its list-price equivalent, its billed cost or seat fee, its seat value and its cost per merged
// pull request (GET /api/usage/value?months=3). Read again every 10 minutes.
import { useCallback, useState } from 'react';
import { usePoll } from '@/hooks/use-poll';
import { get } from '@/lib/api';
import { tokenCount } from '@/model/token-ledger';
import { modeValueLine, valueCells } from '@/model/usage-value';
import type { UsageValue } from '@/model/wire';

const MONTHS = 3;

export function ValueTable() {
  const [v, setV] = useState<UsageValue | undefined>();
  const load = useCallback(async () => {
    const r = await get<UsageValue>(`/api/usage/value?months=${MONTHS}`).catch(() => undefined);
    if (r && Array.isArray(r.accounts) && Array.isArray(r.modes) && Array.isArray(r.months)) setV(r);
  }, []);
  usePoll(load, 10 * 60_000);
  if (!v || v.accounts.length === 0) return null;
  const newest = v.months.at(-1);
  return (
    <div className="grid gap-2 border-t pt-2" data-slot="usage-value">
      <ul className="grid gap-0.5 text-xs text-muted-foreground">
        {v.modes.filter((m) => m.month === newest).map((m) => <li key={m.mode} data-slot="usage-value-mode">{m.month} · {modeValueLine(m)}</li>)}
      </ul>
      <table className="num w-full text-xs">
        <thead className="text-muted-foreground"><tr>
          <th className="text-left font-normal">Month</th><th className="text-left font-normal">Account</th><th className="text-left font-normal">Mode</th>
          <th className="text-right font-normal">List-price equivalent</th><th className="text-right font-normal">Billed or seat</th>
          <th className="text-right font-normal" title="The list-price equivalent over the seat fee">Seat value</th><th className="text-right font-normal">Per merged pull request</th>
        </tr></thead>
        <tbody>
          {v.accounts.slice().reverse().map((r) => {
            const c = valueCells(r);
            return (
              <tr key={`${r.month} ${r.account}`} data-slot="usage-value-row">
                <td>{r.month}</td><td className="max-w-40 truncate">{r.account}</td><td>{r.mode}</td>
                <td className="text-right" title={`${tokenCount(r.tokens)} tokens · ${r.jobs} jobs`}>{c.equivalent}</td><td className="text-right">{c.billed}</td>
                <td className="text-right">{c.seatValue}</td><td className="text-right">{c.perMerged}</td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}
