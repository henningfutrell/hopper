// The Financials view's tables under its rows (issue #3022 part 2): the model mix (the rows by model tier), the unit cost
// of a merged pull request — overall and per group, the spread's inputs on hover —, the oversized jobs (small jobs on the
// strong tier, with what the cheap tier would have cost), the routing savings (issue #3020 part 7) and the cache shifts. All from one GET /api/usage/financials;
// part 4, money with the decimals of the financials settings.
import { Layers, Receipt, TriangleAlert } from 'lucide-react';
import { Empty, Panel } from '@/components/panel';
import { cost, decimalsOf, GROUP_NAMES, money, percent, spreadTitle } from '@/model/financials';
import { jobHref } from '@/model/job';
import { tokenCount } from '@/model/token-ledger';
import type { FinancialGroup, FinancialsView } from '@/model/wire';
import { RoutingSavingsPanel } from './financials-routing';

const TIER_NAMES: Record<string, string> = { cheap: 'cheap', strong: 'strong' };

function ModelMix({ view }: { view: FinancialsView }) {
  return (
    <Panel title="Model mix" icon={Layers} bodyClassName="grid gap-1 p-3 text-xs">
      <p className="text-muted-foreground">The share of the cost by the model tier model routing chose. (none): a job with no model route.</p>
      {view.tiers.map((t) => (
        <div key={t.key} data-slot="financials-tier" className="flex gap-2">
          <span className="w-16 font-mono">{TIER_NAMES[t.key] ?? t.key}</span><span className="tabular-nums">{cost(t, decimalsOf(view))}</span>
          <span className="text-muted-foreground tabular-nums">· {percent(t.share)} · {tokenCount(t.tokens)} tokens · {t.jobs} job{t.jobs === 1 ? '' : 's'}</span>
        </div>
      ))}
    </Panel>
  );
}

function UnitCost({ view }: { view: FinancialsView }) {
  const { all, rows } = view.unitCost;
  return (
    <Panel title="Unit cost" icon={Receipt} bodyClassName="grid gap-2 p-3 text-xs">
      <p className="text-muted-foreground">The cost of each pull request merged in the range: every token of the jobs that merged it, at any time.</p>
      {!all ? <Empty>No pull request merged in this range.</Empty> : <>
        <div data-slot="financials-unit-all" title={spreadTitle(all)} className="underline decoration-dotted">
          Median {money(all.medianUsd, decimalsOf(view))} per merged pull request · worst decile {money(all.worstDecileUsd, decimalsOf(view))} · mean {money(all.meanUsd, decimalsOf(view))} ({all.count} merged)
        </div>
        <div className="overflow-x-auto">
          <table className="w-full text-left">
            <thead className="text-muted-foreground">
              <tr><th className="pr-3 font-normal">{GROUP_NAMES[view.by as FinancialGroup] ?? 'Key'}</th><th className="pr-3 font-normal">Merged</th><th className="pr-3 font-normal">Median</th><th className="pr-3 font-normal">Worst decile</th><th className="pr-3 font-normal">Mean</th><th className="font-normal">Mean tokens</th></tr>
            </thead>
            <tbody>
              {rows.map((u) => (
                <tr key={u.key} data-slot="financials-unit" title={spreadTitle(u)} className="border-t tabular-nums">
                  <td className="py-1 pr-3 font-mono break-all">{u.key}</td><td className="pr-3">{u.count}</td><td className="pr-3">{money(u.medianUsd, decimalsOf(view))}</td>
                  <td className="pr-3">{money(u.worstDecileUsd, decimalsOf(view))}</td><td className="pr-3">{money(u.meanUsd, decimalsOf(view))}</td><td>{tokenCount(Math.round(u.meanTokens))}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </>}
    </Panel>
  );
}

function Oversized({ view }: { view: FinancialsView }) {
  const saving = view.oversized.reduce((n, o) => n + (o.savingUsd ?? 0), 0);
  return (
    <Panel title="Oversized jobs" icon={TriangleAlert} count={view.oversized.length || undefined} bodyClassName="grid gap-1 p-3 text-xs">
      <p className="text-muted-foreground">
        Jobs that ran on the strong tier and are small by Settings → Financials, and what the cheap tier&apos;s model would have cost for the same tokens at list price.
        {saving > 0 && ` Together: ${money(saving, decimalsOf(view))} saved.`}
      </p>
      {view.oversized.length === 0 ? <Empty>No small job ran on the strong tier in this range.</Empty> : view.oversized.map((o) => (
        <div key={o.jobId} data-slot="financials-oversized" className="truncate">
          <a href={jobHref(o.jobId)} className="hover:underline">{o.title ?? o.jobId.slice(0, 8)}</a>
          <span className="text-muted-foreground">
            {o.repo ? ` · ${o.repo}` : ''} · {money(o.costUsd, decimalsOf(view))} · on {o.cheapModel}: {o.cheapCostUsd === undefined ? 'no known price' : `${money(o.cheapCostUsd, decimalsOf(view))}, saves ${money(o.savingUsd ?? 0, decimalsOf(view))}`}
          </span>
        </div>
      ))}
    </Panel>
  );
}

export function FinancialsParts({ view }: { view: FinancialsView }) {
  return (
    <div className="grid gap-3 lg:grid-cols-2">
      <ModelMix view={view} />
      <UnitCost view={view} />
      <Oversized view={view} />
      <RoutingSavingsPanel view={view} />
      <Panel title="Cache shifts" icon={TriangleAlert} bodyClassName="grid gap-1 p-3 text-xs">
        <p className="text-muted-foreground">Rows whose cache read ratio fell sharply against the period before. Settings → Financials sets how sharply.</p>
        {view.cacheShifts.length === 0 ? <Empty>No sharp drop in this range.</Empty> : view.cacheShifts.map((c) => (
          <div key={c.key} data-slot="financials-cache-shift" className="text-warn">{c.key}: {c.why}</div>
        ))}
      </Panel>
    </div>
  );
}
