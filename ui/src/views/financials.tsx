// The Financials view (issue #3022 part 2, design.md "Financials"), the Tokens tab of Usage (#usage/tokens): the
// user's token ledger read over a range — GET /api/usage/financials for the range and group picked. The range's tokens
// against the period before and their run-rate forecast; the range's days stacked (GET /api/usage/tokens?by=day&split=…);
// the rows of the group, which sort by any column and filter by their key; a row drills down to its jobs, each linked to
// its job view and its Tokens panel; then the model mix, the tokens per merged pull request, the oversized jobs and the
// cache shifts (financials-parts.tsx); part 3, each token cap against its tokens (financials-budgets.tsx); the usage alerts
// moved to Usage (issue #3501); part 4, the first read leaves the range to the financials settings' default, and
// the rows show the columns those settings name; part 5, the groups by user, project, tag (with its key) and harness; part 7,
// the reasoning share (financials-reasoning.tsx). Issue #3321: the groups by caller and by class (job or supporting), the
// supporting calls apart, a call of unknown use said so. Export CSV or JSON reads the same query as a file. Issue #3501
// part 2: the tab is Tokens (#usage/tokens), its range, group and tag key are selects, and each row also shows the counts
// the agents' logs report: turns, input, output, cache read, cache write and failed test runs.
// Counts only. Read only.
import { ArrowDown, ArrowUp, Download, Landmark } from 'lucide-react';
import { useEffect, useState } from 'react';
import { TokenDaysChart } from '@/charts/token-days';
import { Empty, Panel } from '@/components/panel';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { download, get } from '@/lib/api';
import {
  changeText, chartSplit, COUNT_COLUMNS, filterRows, financialsPath, forecastTitle, GROUP_NAMES, GROUPS, percent, RANGE_NAMES, RANGES, shownColumns, sortRows, TAG_KEYS, TAG_NAMES, tokens,
  type FinancialsQuery, type SortColumn, type SortDir,
} from '@/model/financials';
import { jobHref } from '@/model/job';
import { unknownNote } from '@/model/call-spend';
import { tokenCount, tokenDays, tokenLine } from '@/model/token-ledger';
import type { FinancialGroup, FinancialRangeKind, FinancialRow, FinancialsView, TagKey, TokenRollupRow } from '@/model/wire';
import { FinancialsBudgets } from './financials-budgets';
import { FinancialsParts } from './financials-parts';
import { ReasoningSharePanel } from './financials-reasoning';
import { WorkUnitsPanel } from './financials-units';

const DAY = 86_400_000;
const dateOf = (iso: string): string => iso.slice(0, 10);
const lastDay = (to: string): string => new Date(Date.parse(to) - DAY).toISOString().slice(0, 10);

/** One choice of a few, as a select: the Tokens tab has one Group by control, not a row of pills (issue #3501 part 2). */
function Pick<T extends string>({ label, slot, options, value, name, onChoose }: { label: string; slot: string; options: readonly T[]; value: T; name: (v: T) => string; onChoose: (v: T) => void }) {
  return (
    <label className="flex items-center gap-1.5 text-xs text-muted-foreground">
      {label}
      <select data-slot={slot} aria-label={label} className="h-8 rounded-md border bg-transparent px-2 text-sm text-foreground dark:bg-input/30" value={value} onChange={(e) => onChoose(e.target.value as T)}>
        {options.map((o) => <option key={o} value={o}>{name(o)}</option>)}
      </select>
    </label>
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

/** The jobs of one row, the most tokens first, each linked to its job view. */
function Drill({ query, rowKey }: { query: FinancialsQuery; rowKey: string }) {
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
          <span className="text-muted-foreground"> · {tokens(j.tokens)}{j.repo ? ` · ${j.repo}` : ''}</span>
        </div>
      ))}
    </div>
  );
}

function Rows({ view, query }: { view: FinancialsView; query: FinancialsQuery }) {
  const [sort, setSort] = useState<{ col: SortColumn; dir: SortDir }>({ col: 'tokens', dir: 'desc' });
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
  const columns = [...shownColumns(view.settings?.columns ?? ['jobs', 'tokens', 'share', 'change', 'forecast', 'cacheReadRatio']), ...COUNT_COLUMNS];
  const cell = (r: FinancialRow, col: (typeof columns)[number]['col']) => {
    switch (col) {
      case 'jobs': return r.jobs;
      case 'tokens': return tokenCount(r.tokens);
      case 'share': return percent(r.share);
      case 'change': return <span title={`${tokens(r.previousTokens)} in the period before`}>{changeText(r.change)}</span>;
      case 'forecast': return r.forecast ? <span title={forecastTitle(r.forecast)}>{tokenCount(Math.round(r.forecast.forecastTokens))}</span> : '-';
      case 'cacheReadRatio': return r.cacheReadRatio === undefined ? '-' : percent(r.cacheReadRatio);
      case 'failedTests': return r.failedTests ?? 0;
      default: return tokenCount(r[col]);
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
              open === r.key && <tr key={`${r.key} jobs`}><td colSpan={columns.length + 1} className="pl-3"><Drill query={query} rowKey={r.key} /></td></tr>,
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
  const save = (format: 'csv' | 'json') => { download(financialsPath({ ...query, format }), `financials-${by}.${format}`).catch((e: Error) => setError(e.message)); };
  const toolbar = (
    <div className="flex flex-wrap items-center gap-2 border-t px-4 py-2">
      <Pick label="Range" slot="financials-range" options={RANGES} value={range} name={(r) => RANGE_NAMES[r]} onChoose={setRange} />
      {custom && <>
        <Input type="date" data-slot="financials-from" aria-label="From" value={from} onChange={(e) => setFrom(e.target.value)} className="h-8 w-36" />
        <Input type="date" data-slot="financials-to" aria-label="To" value={to} onChange={(e) => setTo(e.target.value)} className="h-8 w-36" />
      </>}
      <Pick label="Group by" slot="financials-group" options={GROUPS} value={by} name={(g) => GROUP_NAMES[g]} onChoose={setBy} />
      {by === 'tag' && <Pick label="Tag key" slot="financials-tag" options={TAG_KEYS} value={tag} name={(k) => TAG_NAMES[k]} onChoose={setTag} />}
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
      <Panel title="Tokens" icon={Landmark} action={exports} toolbar={toolbar} sticky bodyClassName="space-y-3 p-3 text-sm">
        <p className="text-xs text-muted-foreground">
          The tokens your jobs&apos; agents used, from the token ledger, as their logs report them. Pick a row to see its jobs.
        </p>
        {error && <p className="text-xs text-bad">{error}</p>}
        {!ready ? <Empty>Pick the first and the last day.</Empty> : !view || !t ? <Empty>Loading…</Empty> : (
          <>
            <div className="grid gap-1">
              <div className="text-xs text-muted-foreground">{dateOf(view.range.from)} to {lastDay(view.range.to)}, against {dateOf(view.range.previous.from)} to {lastDay(view.range.previous.to)}</div>
              <div data-slot="financials-total"><span className="text-base font-medium">{tokens(t.tokens)}</span> · {tokenLine(t)}</div>
              {view.supportingCalls && <div data-slot="financials-supporting" className="text-xs text-muted-foreground">Of it, supporting calls outside the job sessions: {tokens(view.supportingCalls.tokens)}{view.supportingCalls.unknownCalls ? ` · ${unknownNote(view.supportingCalls)}` : ''}</div>}
              <div className="flex flex-wrap gap-x-4 text-xs">
                <span data-slot="financials-change">{changeText(t.change)} against {tokens(t.previousTokens)} in the period before</span>
                <span data-slot="financials-forecast" title={forecastTitle(t.forecast)} className="underline decoration-dotted">Forecast: {tokens(t.forecast.forecastTokens)} by {lastDay(view.range.to)}</span>
              </div>
            </div>
            {t.tokens === 0 ? <Empty>No token use in this range.</Empty> : <>
              <DaysChart view={view} by={by} />
              <Rows key={`${by} ${path}`} view={view} query={query} />
            </>}
          </>
        )}
      </Panel>
      {view && <FinancialsBudgets budgets={view.budgets ?? []} />}
      {view && <ReasoningSharePanel view={view} />}
      {view && <WorkUnitsPanel view={view} />}
      {view && view.total.tokens > 0 && <FinancialsParts view={view} />}
    </div>
  );
}
