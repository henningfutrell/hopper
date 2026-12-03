// Reconciliation on Usage (issue #3021 part 3, design.md "Reconciliation"): for each usage-based account, each day of the
// last 30 up to yesterday, the token ledger's cost beside the Analytics API's daily report and the difference
// (GET /api/usage/reconciliation?days=30), so drift in the price book or the parser shows. Read again every 10 minutes.
import { useCallback, useState } from 'react';
import { usePoll } from '@/hooks/use-poll';
import { get } from '@/lib/api';
import { tokenCount } from '@/model/token-ledger';
import { reconciliationLine } from '@/model/usage-pricing';
import type { UsageReconciliation } from '@/model/wire';

const DAYS = 30;
const money = (n: number | undefined): string => (n === undefined ? '—' : `${n < 0 ? '−' : ''}$${Math.abs(n).toFixed(2)}`);

export function ReconciliationTable() {
  const [r, setR] = useState<UsageReconciliation | undefined>();
  const load = useCallback(async () => {
    const v = await get<UsageReconciliation>(`/api/usage/reconciliation?days=${DAYS}`).catch(() => undefined);
    if (v && Array.isArray(v.rows) && Array.isArray(v.accounts)) setR(v);
  }, []);
  usePoll(load, 10 * 60_000);
  if (!r) return null;
  return (
    <div className="grid gap-2 border-t pt-2" data-slot="usage-reconciliation">
      <p className="text-xs text-muted-foreground" data-slot="usage-reconciliation-line">{reconciliationLine(r)}</p>
      {r.rows.length > 0 && (
        <table className="num w-full text-xs">
          <thead className="text-muted-foreground"><tr><th className="text-left font-normal">Day</th><th className="text-left font-normal">Account</th><th className="text-right font-normal">Ledger</th><th className="text-right font-normal">Report</th><th className="text-right font-normal">Difference</th></tr></thead>
          <tbody>
            {r.rows.slice().reverse().map((row) => (
              <tr key={`${row.account} ${row.date}`} data-slot="usage-reconciliation-row">
                <td>{row.date}</td><td className="max-w-40 truncate">{row.account}</td>
                <td className="text-right" title={`${tokenCount(row.ledgerTokens)} tokens`}>{row.costKnown ? '' : '~'}{money(row.ledgerUsd)}</td>
                <td className="text-right" title={row.reportTokens === undefined ? 'no report that day' : `${tokenCount(row.reportTokens)} tokens`}>{money(row.reportUsd)}</td>
                <td className="text-right">{money(row.differenceUsd)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </div>
  );
}
