// The accounts each part of the hopper acts as (design.md "Usage and accounts (issue #18)"), from GET /api/accounts: on
// Machines, Accounts, below the tool accounts (issue #3501 moved it from Usage). The panel folds, and stays folded over a reload.
import { UserRound } from 'lucide-react';
import { Empty, Panel } from '@/components/panel';
import { accountFacts, serviceLabel } from '@/model/usage';
import type { PartAccount } from '@/model/wire';
import { useHopper } from '@/store';

function AccountRow({ a }: { a: PartAccount }) {
  return (
    <li className="space-y-1 py-3 first:pt-0 last:pb-0">
      <div className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5">
        <span className="text-sm font-semibold">{serviceLabel(a.service)}</span>
        <span className="min-w-0 font-mono text-sm break-all">{a.identity ?? <span className="text-muted-foreground">unknown</span>}</span>
      </div>
      <div className="text-[11px] text-muted-foreground">{a.role} <code className="font-mono text-foreground/80">{a.instance}</code></div>
      {accountFacts(a).length > 0 && (
        <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-0.5 text-xs">
          {accountFacts(a).map(([k, v]) => <div key={k} className="contents"><dt className="text-muted-foreground">{k}</dt><dd className="min-w-0 break-words">{v}</dd></div>)}
        </dl>
      )}
      {a.problem && <div className="text-xs text-warn">{a.problem}</div>}
    </li>
  );
}

/** The parts' accounts, read with the usage report. */
export function PartAccounts() {
  const accounts = useHopper((s) => s.accounts);
  return (
    <Panel title="Part accounts" icon={UserRound} fold="usage.accounts" count={accounts.length || ''}>
      {accounts.length ? <ul className="divide-y">{accounts.map((a) => <AccountRow key={`${a.role}/${a.instance}`} a={a} />)}</ul>
        : <Empty>no part reports an account</Empty>}
    </Panel>
  );
}
