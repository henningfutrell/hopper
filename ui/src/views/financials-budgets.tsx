// The Financials view's Budgets panel (issue #3022 part 3): each cap of the token budget that is on, against what it
// counts now — a running job, today, this month, in all or per repository —, the reached ones marked, a month cap's
// run-rate forecast on hover, a job's linked to its job view. The caps are set in Settings → Token budget. Part 8: each usage
// source's account day budget (issue #2966) too, set on its usage source. Part 10: each project's month cap.
import { Gauge } from 'lucide-react';
import { Panel } from '@/components/panel';
import { budgetText, budgetTitle, type MoneyFormat } from '@/model/financials';
import { jobHref } from '@/model/job';
import type { BudgetUse } from '@/model/wire';

/** `money`: the view's money format (part 9: its currency too). */
export function FinancialsBudgets({ budgets, money }: { budgets: readonly BudgetUse[]; money: MoneyFormat }) {
  if (budgets.length === 0) return null;
  const reached = budgets.filter((b) => b.reached).length;
  return (
    <Panel title="Budgets" icon={Gauge} count={reached || undefined} bodyClassName="grid gap-1 p-3 text-xs">
      <p className="text-muted-foreground">
        Each cap of the token budget, against what it counts now, whatever the range. A reached day or month cap holds the jobs it covers. Change the caps in
        Settings, Token budget. An account day budget slows its account's jobs to the soft lanes; set it on its usage source in Usage.
      </p>
      {budgets.map((b) => (
        <div key={`${b.cap} ${b.key}`} data-slot="financials-budget" data-reached={b.reached} title={budgetTitle(b, money)} className={b.reached ? 'text-bad' : undefined}>
          {b.window === 'job' ? <a href={jobHref(b.key)} className="hover:underline">{budgetText(b, money)}</a> : budgetText(b, money)}
        </div>
      ))}
    </Panel>
  );
}
