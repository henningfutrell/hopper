// The Financials view (issue #3022 part 2, design.md "Financials"), the Financials tab of Usage (#usage/financials): the
// user's token ledger read as money — GET /api/usage/financials for the range and group picked. The range's total against
// the period before and its run-rate forecast; the range's days stacked (GET /api/usage/tokens?by=day&split=…); the rows
// of the group, which sort by any column and filter by their key; a row drills down to its jobs, each linked to its job
// view and its Tokens panel; then the model mix, the unit cost, the oversized jobs and the cache shifts
// (financials-parts.tsx); part 3, each budget against its spend (financials-budgets.tsx); the usage alerts (issue #3023 part 4,
// usage-alerts.tsx); part 4, the first read leaves the range to the financials settings' default, and the rows show the columns
// and the money the decimals those settings name; part 5, the groups by user, project, tag (with its key), provider, harness
// and billing mode, and the billed cost apart from the equivalent; part 6, the subscription value (financials-value.tsx); part 7, the reasoning share (financials-reasoning.tsx). Issue #3321: the groups by caller and by class (job or supporting), the supporting calls apart, a call of unknown use said so. Export CSV or JSON reads the same query as a file.
// Counts only. Read only.
import { ArrowDown, ArrowUp, Download, Landmark } from 'lucide-react';
import { useEffect, useState } from 'react';
import { TokenDaysChart } from '@/charts/token-days';
import { Empty, Panel } from '@/components/panel';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { download, get } from '@/lib/api';
import {
  changeText, chartSplit, cost, currencyNote, moneyOf, filterRows, financialsPath, forecastTitle, GROUP_NAMES, GROUPS, money, percent, RANGE_NAMES, RANGES, shownColumns, sortRows, TAG_KEYS, TAG_NAMES,
  type FinancialsQuery, type MoneyFormat, type SortColumn, type SortDir,
} from '@/model/financials';
import { jobHref } from '@/model/job';
import { unknownNote } from '@/model/call-spend';
import { tokenCount, tokenDays, tokenLine } from '@/model/token-ledger';
import type { FinancialGroup, FinancialRangeKind, FinancialRow, FinancialsView, TagKey, TokenRollupRow } from '@/model/wire';
import { FinancialsBudgets } from './financials-budgets';
import { FinancialsParts } from './financials-parts';
import { SubscriptionValuePanel } from './financials-value';
import { ReasoningSharePanel } from './financials-reasoning';
import { WorkUnitsPanel } from './financials-units';
import { FinancialsAlerts } from './usage-alerts';

const DAY = 86_400_000;
const dateOf = (iso: string): string => iso.slice(0, 10);
const lastDay = (to: string): string => new Date(Date.parse(to) - DAY).toISOString().slice(0, 10);

function Choices<T extends string>({ label, options, value, name, onChoose }: { label: string; options: readonly T[]; value: T; name: (v: T) => string; onChoose: (v: T) => void }) {
  return (
    <div className="flex flex-wrap gap-1" role="group" aria-label={label}>
      {options.map((o) => <Button key={o} size="sm" variant={o === value ? 'default' : 'outline'} aria-pressed={o === value} onClick={() => onChoose(o)}>{name(o)}</Button>)}
    </div>
  );
}

/** The range's days, stacked by the group when the ledger can split by it. */
function DaysChart({ view, by }: { view: FinancialsView; by: FinancialGroup }) {
  const split = chartSplit(by);
  const since = dateOf(view.range.from);
  const [groups, setGroups] = useState<{ key: string; groups: TokenRollupRow[] } | null>(null);
  const key = `${split} ${since}`;
  useEffect(() => {
    let gone = false;
    get<{ groups: TokenRollupRow[] }>(`/api/usage/tokens?${new URLSearchParams({ by: 'day', split, since })}`)
      .then((r) => { if (!gone && Array.isArray(r?.groups)) setGroups({ key, groups: r.groups }); }, () => {});
    return () => { gone = true; };
  }, [split, since, key]);
  if (groups?.key !== key) return null;
  const { days, stacks } = tokenDays(groups.groups, view.range.days, lastDay(view.range.to));
  return (
    <div className="grid gap-2">
      <div className="text-xs text-muted-foreground">Tokens per day, stacked by {GROUP_NAMES[split as FinancialGroup].toLowerCase()}</div>
      <TokenDaysChart days={days} stacks={stacks} />
      <div className="flex flex-wrap gap-x-3 gap-y-1">
        {stacks.map((s) => (
          <span key={s.key} className="flex items-center gap-1.5 text-[11px] text-muted-foreground">
            <span className="size-2 rounded-sm" style={{ background: s.color }} /><span data-slot="financials-chart-stack">{s.key}</span>
          </span>
        ))}
      </div>
    </div>
  );
}

/** The jobs of one row, the costliest first, each linked to its job view. */
function Drill({ query, rowKey, decimals }: { query: FinancialsQuery; rowKey: string; decimals: MoneyFormat }) {
  const path = financialsPath({ ...query, key: rowKey });
  const [read, setRead] = useState<{ path: string; jobs: NonNullable<FinancialsView['jobs']> } | null>(null);
  useEffect(() => {
    let gone = false;
    get<FinancialsView>(path).then((v) => { if (!gone) setRead({ path, jobs: v?.jobs ?? [] }); }, () => {});
    return () => { gone = true; };
  }, [path]);
  if (read?.path !== path) return <div className="py-1 text-xs text-muted-foreground">Loading…</div>;
  if (read.jobs.length === 0) return <div className="py-1 text-xs text-muted-foreground">No job in this row.</div>;
  return (
    <div className="grid gap-0.5 py-1">
      {read.jobs.map((j) => (
        <div key={j.jobId} data-slot="financials-drill-job" className="truncate text-xs">
          <a href={jobHref(j.jobId)} className="hover:underline">{j.title ?? j.jobId.slice(0, 8)}</a>
          <span className="text-muted-foreground"> · {cost(j, decimals)}{j.cost ? ` (${money(j.cost.billedUsd, decimals)} billed)` : ''} · {tokenCount(j.tokens)} tokens{j.repo ? ` · ${j.repo}` : ''}</span>
        </div>
      ))}
    </div>
  );
}

function Rows({ view, query }: { view: FinancialsView; query: FinancialsQuery }) {
  const [sort, setSort] = useState<{ col: SortColumn; dir: SortDir }>({ col: 'costUsd', dir: 'desc' });
  const [filter, setFilter] = useState('');
  const [open, setOpen] = useState<string | null>(null);
  const rows = sortRows(filterRows(view.rows, filter), sort.col, sort.dir);
  const sortBy = (col: SortColumn) => setSort((s) => (s.col === col ? { col, dir: s.dir === 'desc' ? 'asc' : 'desc' } : { col, dir: col === 'key' ? 'asc' : 'desc' }));
  const head = (col: SortColumn, label: string) => (
    <th key={col} className="pr-3 font-normal" aria-sort={sort.col === col ? (sort.dir === 'asc' ? 'ascending' : 'descending') : 'none'}>
      <button type="button" className="inline-flex items-center gap-0.5 hover:text-foreground" onClick={() => sortBy(col)}>
        {label}{sort.col === col && (sort.dir === 'asc' ? <ArrowUp className="size-3" /> : <ArrowDown className="size-3" />)}
      </button>
    </th>
  );
  const d = moneyOf(view);
  const columns = shownColumns(view.settings?.columns ?? ['jobs', 'tokens', 'costUsd', 'billedUsd', 'share', 'change', 'forecast', 'cacheReadRatio']);
  const cell = (r: FinancialRow, col: (typeof columns)[number]['col']) => {
    switch (col) {
      case 'jobs': return r.jobs;
      case 'tokens': return tokenCount(r.tokens);
      case 'costUsd': return cost(r, d);
      case 'billedUsd': return r.cost ? money(r.cost.billedUsd, d) : '—';
      case 'share': return percent(r.share);
      case 'change': return <span title={`${money(r.previousCostUsd, d)} in the period before`}>{changeText(r.change)}</span>;
      case 'forecast': return r.forecast ? <span title={forecastTitle(r.forecast, d)}>{money(r.forecast.forecastUsd, d)}</span> : '—';
      case 'cacheReadRatio': return r.cacheReadRatio === undefined ? '—' : percent(r.cacheReadRatio);
    }
  };
  return (
    <div className="grid gap-2">
      <Input data-slot="financials-filter" value={filter} onChange={(e) => setFilter(e.target.value)} placeholder={`Filter by ${GROUP_NAMES[view.by as FinancialGroup]?.toLowerCase() ?? 'key'}`} className="h-8 max-w-xs" />
      <div className="overflow-x-auto">
        <table className="w-full text-left text-xs">
          <thead className="text-muted-foreground"><tr>{head('key', GROUP_NAMES[view.by as FinancialGroup] ?? 'Key')}{columns.map((c) => head(c.col, c.label))}</tr></thead>
          <tbody>
            {rows.map((r) => [
              <tr key={r.key} data-slot="financials-row" className="border-t">
                <td className="py-1 pr-3">
                  <button type="button" data-slot="financials-row-key" aria-expanded={open === r.key} className="font-mono break-all text-left hover:underline" onClick={() => setOpen((o) => (o === r.key ? null : r.key))}>{r.key}</button>
                  {r.unknownCalls ? <div data-slot="financials-row-unknown" className="text-muted-foreground">{unknownNote(r)}</div> : null}
                </td>
                {columns.map((c) => <td key={c.col} className="pr-3 tabular-nums">{cell(r, c.col)}</td>)}
              </tr>,
              open === r.key && <tr key={`${r.key} jobs`}><td colSpan={columns.length + 1} className="pl-3"><Drill query={query} rowKey={r.key} decimals={d} /></td></tr>,
            ])}
          </tbody>
        </table>
      </div>
      {rows.length === 0 && <Empty>No row holds that text.</Empty>}
    </div>
  );
}

export function Financials() {
  // None picked yet: the daemon reads the settings' default range, and the view shows the range it answered.
  const [picked, setRange] = useState<FinancialRangeKind | null>(null);
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const [by, setBy] = useState<FinancialGroup>('repo');
  const [tag, setTag] = useState<TagKey>('team');
  const [read, setRead] = useState<{ path: string; view: FinancialsView } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const custom = picked === 'custom';
  const ready = !custom || (from !== '' && to !== '');
  const query: FinancialsQuery = { ...(picked ? { range: picked } : {}), ...(custom ? { from, to } : {}), by, ...(by === 'tag' ? { tag } : {}) };
  const path = financialsPath(query);
  useEffect(() => {
    if (!ready) return;
    let gone = false;
    get<FinancialsView>(path).then((v) => { if (!gone) { setRead(Array.isArray(v?.rows) ? { path, view: v } : null); setError(null); } }, (e: Error) => { if (!gone) setError(e.message); });
    return () => { gone = true; };
  }, [path, ready]);
  const view = read?.path === path ? read.view : null;
  const range: FinancialRangeKind = picked ?? (read?.view.range.range as FinancialRangeKind | undefined) ?? 'month';
  const d = moneyOf(view ?? {});
  const save = (format: 'csv' | 'json') => { download(financialsPath({ ...query, format }), `financials-${by}.${format}`).catch((e: Error) => setError(e.message)); };
  const toolbar = (
    <div className="flex flex-wrap items-center gap-2 border-t px-4 py-2">
      <Choices label="Range" options={RANGES} value={range} name={(r) => RANGE_NAMES[r]} onChoose={setRange} />
      {custom && <>
        <Input type="date" data-slot="financials-from" aria-label="From" value={from} onChange={(e) => setFrom(e.target.value)} className="h-8 w-36" />
        <Input type="date" data-slot="financials-to" aria-label="To" value={to} onChange={(e) => setTo(e.target.value)} className="h-8 w-36" />
      </>}
      <Choices label="Group by" options={GROUPS} value={by} name={(g) => GROUP_NAMES[g]} onChoose={setBy} />
      {by === 'tag' && <Choices label="Tag key" options={TAG_KEYS} value={tag} name={(k) => TAG_NAMES[k]} onChoose={setTag} />}
    </div>
  );
  const exports = (
    <div className="flex gap-1">
      <Button size="xs" variant="ghost" disabled={!ready} onClick={() => save('csv')}><Download />Export CSV</Button>
      <Button size="xs" variant="ghost" disabled={!ready} onClick={() => save('json')}><Download />Export JSON</Button>
    </div>
  );
  const t = view?.total;
  return (
    <div className="space-y-3">
      <Panel title="Financials" icon={Landmark} action={exports} toolbar={toolbar} sticky bodyClassName="space-y-3 p-3 text-sm">
        <p className="text-xs text-muted-foreground">
          What your jobs&apos; agents spent, from the token ledger. The equivalent cost is at list price: an estimate, not a bill. The billed cost is the part on accounts billed by tokens. Pick a row to see its jobs.
        </p>
        {currencyNote(d) && <p data-slot="financials-currency" className="text-xs text-muted-foreground">{currencyNote(d)}</p>}
        {error && <p className="text-xs text-bad">{error}</p>}
        {!ready ? <Empty>Pick the first and the last day.</Empty> : !view || !t ? <Empty>Loading…</Empty> : (
          <>
            <div className="grid gap-1">
              <div className="text-xs text-muted-foreground">{dateOf(view.range.from)} to {lastDay(view.range.to)}, against {dateOf(view.range.previous.from)} to {lastDay(view.range.previous.to)}</div>
              <div data-slot="financials-total"><span className="text-base font-medium">{cost(t, d)}</span> equivalent{t.cost ? <> · <span data-slot="financials-billed">{money(t.cost.billedUsd, d)}</span> billed</> : null} · {tokenCount(t.tokens)} tokens · {tokenLine(t)}</div>
              {view.supportingCalls && <div data-slot="financials-supporting" className="text-xs text-muted-foreground">Of it, supporting calls outside the job sessions: {money(view.supportingCalls.costUsd, d)} · {tokenCount(view.supportingCalls.tokens)} tokens{view.supportingCalls.unknownCalls ? ` · ${unknownNote(view.supportingCalls)}` : ''}</div>}
              <div className="flex flex-wrap gap-x-4 text-xs">
                <span data-slot="financials-change">{changeText(t.change)} against {money(t.previousCostUsd, d)} in the period before</span>
                <span data-slot="financials-forecast" title={forecastTitle(t.forecast, d)} className="underline decoration-dotted">Forecast: {money(t.forecast.forecastUsd, d)} by {lastDay(view.range.to)}</span>
              </div>
            </div>
            {t.tokens === 0 ? <Empty>No token use in this range.</Empty> : <>
              <DaysChart view={view} by={by} />
              <Rows key={`${by} ${path}`} view={view} query={query} />
            </>}
          </>
        )}
      </Panel>
      {view && <FinancialsBudgets budgets={view.budgets ?? []} money={d} />}
      {view && <SubscriptionValuePanel view={view} />}
      {view && <ReasoningSharePanel view={view} />}
      {view && <WorkUnitsPanel view={view} />}
      <FinancialsAlerts />
      {view && view.total.tokens > 0 && <FinancialsParts view={view} />}
    </div>
  );
}
