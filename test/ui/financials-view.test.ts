// @vitest-environment happy-dom
// Issue #3022 part 2: the Financials view, a tab of Usage (#usage/financials), and its Dashboard panel, rendered against a
// fake of GET /api/usage/financials and GET /api/usage/tokens. The view picks a range and a group, sorts and filters the
// rows, shows the forecast's and the unit cost's inputs on hover, drills down from a row to its jobs (each linked to its
// job view, which holds its Tokens panel) and exports CSV or JSON. The panel shows this month so far, its change, the
// forecast and the top spenders.
//
// Feature: the Financials view
//   Scenario: the model sorts, filters and words the rows, the forecast and the unit cost
//   Scenario: the view reads this month by repository and shows the total, its change and forecast, and the rows
//   Scenario: a group, a range or custom dates read again; the chart stacks the range's days
//   Scenario: a column header sorts the rows, and the filter keeps the rows whose key holds its text
//   Scenario: a row drills down to its jobs, each linked to its job view
//   Scenario: Export CSV and Export JSON read the same query as a file
//   Scenario: the Dashboard panel shows this month so far and links to the view
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { FinancialRow, FinancialsView, Forecast, UnitCost } from '../../src/domain/financials.ts';
import type { BudgetUse } from '../../src/domain/financials-budgets.ts';
import { DEFAULT_FINANCIALS_SETTINGS } from '../../src/domain/financials-settings.ts';

const totals = (costUsd: number, input = costUsd * 1000) => ({ turns: 1, input, output: 0, cacheRead: input, cacheWrite: 0, costUsd, costKnown: true, cost: { equivalentUsd: costUsd, billedUsd: 0, costKnown: true, unpricedTokens: 0 } });
const forecast = (spentUsd: number): Forecast => ({ method: 'run_rate', spentUsd, elapsedDays: 2, days: 31, forecastUsd: (spentUsd / 2) * 31 });
const row = (key: string, costUsd: number, extra: Partial<FinancialRow> = {}): FinancialRow => ({
  key, ...totals(costUsd), jobs: 1, tokens: costUsd * 2000, share: 0, previousCostUsd: 0, previousTokens: 0, cacheReadRatio: 0.5, forecast: forecast(costUsd), ...extra,
});
const UNIT: UnitCost = { key: 'all', count: 3, meanUsd: 1, medianUsd: 0.8, worstDecileUsd: 2.5, meanTokens: 1_200_000 };
const VIEW: FinancialsView = {
  range: { range: 'month', from: '2026-12-01T00:00:00.000Z', to: '2027-01-01T00:00:00.000Z', days: 31, previous: { from: '2026-11-01T00:00:00.000Z', to: '2026-12-01T00:00:00.000Z', days: 30 } },
  by: 'repo',
  total: { ...totals(4), tokens: 8000, previousCostUsd: 2, change: 1, forecast: forecast(4) },
  rows: [row('o/a', 3, { share: 0.75, previousCostUsd: 1, change: 2 }), row('o/b', 1, { share: 0.25, jobs: 2 })],
  tiers: [row('strong', 3, { share: 0.75 }), row('cheap', 1, { share: 0.25 })],
  unitCost: { all: UNIT, rows: [{ ...UNIT, key: 'o/a' }] },
  oversized: [{ jobId: 'j9', title: 'small fix', repo: 'o/a', costUsd: 2, tokens: 4000, cheapModel: 'claude-sonnet-5-5', cheapCostUsd: 0.5, savingUsd: 1.5 }],
  cacheShifts: [{ key: 'o/b', cacheReadRatio: 0.1, previousCacheReadRatio: 0.6, why: 'The cache answered 10% of the input, against 60% in the period before.' }],
  budgets: [
    { cap: 'repoMonthCostUsd', window: 'month', key: 'o/a', repo: 'o/a', period: '2026-12', unit: 'USD', limit: 2, used: 3, share: 1.5, reached: true, forecast: { method: 'run_rate', used: 3, elapsedDays: 2, days: 31, forecastUsed: 46.5 } },
    { cap: 'jobTokens', window: 'job', key: 'j1', title: 'first job', repo: 'o/a', unit: 'tokens', limit: 1_000_000, used: 400_000, share: 0.4, reached: false },
  ],
  routing: {
    jobs: 2, actualUsd: 1, frontierUsd: 4, savingUsd: 3, savingShare: 0.75, unpriced: 1,
    rows: [{ jobId: 'j7', title: 'routed fix', repo: 'o/a', frontier: 'claude-opus-5-5', models: ['claude-sonnet-5-5'], actualUsd: 1, frontierUsd: 4, savingUsd: 3 }],
    shadow: [{ strategy: 'escalation', runs: 4, same: 3, differ: 1, refused: 0, actualUsd: 0.5, wouldUsd: 2, unpriced: 0 }],
    turns: { efficient: 5, frontier: 1, signals: { routine: 5, 'repeated-tool-errors': 1 } },
    shadowTurns: { efficient: 3, frontier: 2, signals: { routine: 3, 'tool-errors': 2 } },
  },
  settings: DEFAULT_FINANCIALS_SETTINGS,
  value: {
    months: ['2026-12'], thresholds: { idleValue: 0.5, heavyValue: 2 }, idle: 1, heavy: 1,
    seats: [
      { account: 'quiet@example.com', month: '2026-12', equivalentUsd: 0, tokens: 0, jobs: 0, elapsedDays: 2, days: 31, seatFeeUsd: 100, seatValue: 0, paceValue: 0, use: 'idle' },
      { account: 'busy@example.com', month: '2026-12', equivalentUsd: 40, tokens: 9000, jobs: 3, elapsedDays: 2, days: 31, seatFeeUsd: 200, seatValue: 0.2, paceValue: 3.1, use: 'heavy' },
    ],
    billed: [{ account: 'api@example.com', month: '2026-12', mode: 'api-key', equivalentUsd: 6, billedUsd: 6, tokens: 3000, jobs: 1 }],
  },
  reasoning: {
    metered: true, thresholds: { riseFactor: 2, minShare: 0.1, minTokens: 100_000 },
    rows: [
      { model: 'gpt-5', calls: 4, output: 200_000, reasoning: 100_000, share: 0.5, previousCalls: 3, previousOutput: 200_000, previousReasoning: 20_000, previousShare: 0.1 },
      { model: 'claude-opus-5-5', calls: 2, output: 50_000, reasoning: 0, share: 0, previousCalls: 0, previousOutput: 0, previousReasoning: 0 },
    ],
    shifts: [{ model: 'gpt-5', share: 0.5, previousShare: 0.1, why: 'Reasoning was 50% of the output, against 10% in the period before. Look for a model, harness or hopper update between the two periods.' }],
  },
  workUnits: [
    { name: 'Reports', outcome: 'job_finished', kinds: ['research'], count: 2, costUsd: 3, costKnown: true, tokens: 6000, spread: { count: 2, meanUsd: 1.5, medianUsd: 1.5, worstDecileUsd: 2, meanTokens: 3000 } },
    { name: 'Issues closed', outcome: 'issue_closed', kinds: [], count: 0, costUsd: 0, costKnown: true, tokens: 0 },
  ],
};
const DRILL: FinancialsView = { ...VIEW, jobs: [{ jobId: 'j1', title: 'first job', repo: 'o/a', ...totals(2), tokens: 4000 }, { jobId: 'j2', ...totals(1), tokens: 2000 }] };
const TOKENS = { by: 'day', total: totals(4), groups: [{ key: '2026-12-02', jobs: 1, ...totals(4), parts: [{ key: 'o/a', jobs: 1, ...totals(3) }, { key: 'o/b', jobs: 1, ...totals(1) }] }], top: [], waste: [], perMerged: { pullRequests: 0 } };

let calls: string[] = [];
let saved: string[] = [];
let root: Root | undefined;

function fakeDaemon() {
  const json = (b: unknown) => new Response(JSON.stringify(b), { status: 200, headers: { 'content-type': 'application/json' } });
  return vi.fn(async (input: string) => {
    const path = String(input);
    calls.push(path);
    const q = new URLSearchParams(path.split('?')[1] ?? '');
    if (path.startsWith('/api/usage/tokens')) return json(TOKENS);
    if (path.startsWith('/api/usage/financials') && q.get('format') === 'csv') return new Response('key,jobs\n', { status: 200, headers: { 'content-type': 'text/csv', 'content-disposition': 'attachment; filename="financials-repo-2026-12-01.csv"' } });
    if (path.startsWith('/api/usage/financials')) return json(q.has('key') ? DRILL : { ...VIEW, by: q.get('by') ?? 'repo' });
    return json({});
  });
}

async function render(module: string, name: string) {
  calls = []; saved = [];
  localStorage.clear();
  localStorage.setItem('jh_session', 'a'.repeat(64));
  vi.stubGlobal('fetch', fakeDaemon());
  URL.createObjectURL = () => 'blob:x';
  URL.revokeObjectURL = () => {};
  HTMLAnchorElement.prototype.click = function click(this: HTMLAnchorElement) { saved.push(this.download); };
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  document.body.innerHTML = '<div id="root"></div>';
  vi.resetModules();
  // Browser code, type-checked by ui/tsconfig.json: imported by path.
  const m = (await import(module)) as Record<string, () => ReturnType<typeof createElement>>;
  await act(async () => { root = createRoot(document.getElementById('root')!); root.render(createElement(m[name]!)); });
  for (let i = 0; i < 3; i++) await act(async () => { await new Promise((r) => setTimeout(r, 0)); });
}

const texts = (slot: string) => [...document.querySelectorAll(`[data-slot="${slot}"]`)].map((e) => e.textContent ?? '');
const button = (text: RegExp) => [...document.querySelectorAll('button')].find((b) => text.test(b.textContent ?? '')) as HTMLButtonElement | undefined;
const financialsCalls = () => calls.filter((c) => c.startsWith('/api/usage/financials'));
async function click(el: HTMLElement | undefined) { await act(async () => { el!.click(); }); for (let i = 0; i < 2; i++) await act(async () => { await new Promise((r) => setTimeout(r, 0)); }); }
async function type(el: HTMLInputElement, value: string) {
  await act(async () => {
    Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el) as object, 'value')!.set!.call(el, value);
    el.dispatchEvent(new Event('input', { bubbles: true }));
  });
  for (let i = 0; i < 2; i++) await act(async () => { await new Promise((r) => setTimeout(r, 0)); });
}

afterEach(async () => {
  await act(async () => root?.unmount());
  root = undefined;
  vi.unstubAllGlobals();
});

const MODEL = '../../ui/src/model/financials.ts';
const VIEW_MODULE = '../../ui/src/views/financials.tsx';
const PANEL = '../../ui/src/views/dashboard/financials.tsx';

interface Model {
  financialsPath(q: Record<string, string | undefined>): string;
  sortRows(rows: FinancialRow[], by: string, dir: 'asc' | 'desc'): FinancialRow[];
  filterRows(rows: FinancialRow[], text: string): FinancialRow[];
  changeText(change: number | undefined): string;
  forecastTitle(f: Forecast): string;
  spreadTitle(u: UnitCost): string;
  chartSplit(by: string): string;
  budgetText(u: BudgetUse): string;
  budgetTitle(u: BudgetUse): string | undefined;
}

describe('the financials model', () => {
  it('names the query in a fixed order and leaves out what is not set', async () => {
    const { financialsPath } = (await import(MODEL)) as Model;
    expect(financialsPath({ range: 'month', by: 'repo' })).toBe('/api/usage/financials?range=month&by=repo');
    expect(financialsPath({ range: 'custom', from: '2026-11-01', to: '2026-11-30', by: 'model', repo: 'o/a', key: 'claude-opus-5-5', format: 'csv' }))
      .toBe('/api/usage/financials?range=custom&from=2026-11-01&to=2026-11-30&by=model&repo=o%2Fa&key=claude-opus-5-5&format=csv');
  });

  it('sorts by a column either way, a row with no value last, and filters by the key', async () => {
    const { sortRows, filterRows } = (await import(MODEL)) as Model;
    const rows = [row('o/b', 1, { change: 0.5 }), row('o/a', 3), row('x/c', 2, { change: -0.5 })];
    expect(sortRows(rows, 'costUsd', 'desc').map((r) => r.key)).toEqual(['o/a', 'x/c', 'o/b']);
    expect(sortRows(rows, 'key', 'asc').map((r) => r.key)).toEqual(['o/a', 'o/b', 'x/c']);
    expect(sortRows(rows, 'change', 'asc').map((r) => r.key)).toEqual(['x/c', 'o/b', 'o/a']);
    expect(sortRows(rows, 'change', 'desc').map((r) => r.key)).toEqual(['o/b', 'x/c', 'o/a']);
    expect(sortRows(rows, 'forecast', 'desc').map((r) => r.key)).toEqual(['o/a', 'x/c', 'o/b']);
    expect(filterRows(rows, ' O/ ').map((r) => r.key)).toEqual(['o/b', 'o/a']);
    expect(filterRows(rows, '')).toHaveLength(3);
  });

  it('words the change, the forecast and the unit cost with their inputs', async () => {
    const { changeText, forecastTitle, spreadTitle } = (await import(MODEL)) as Model;
    expect([changeText(1), changeText(-0.25), changeText(0), changeText(undefined)]).toEqual(['+100%', '-25%', '0%', 'new']);
    expect(forecastTitle(forecast(4))).toBe('Run rate: $4.00 spent in 2.0 of 31 days, so $62.00 by the end of the range.');
    expect(spreadTitle(UNIT)).toBe('3 merged pull requests: mean $1.00, median $0.80, worst decile $2.50 (the 90th percentile), 1.2M tokens on average.');
  });

  it('names a tag key and a project in the query, and sorts by the billed cost (part 5)', async () => {
    const { financialsPath, sortRows } = (await import(MODEL)) as Model;
    expect(financialsPath({ by: 'tag', tag: 'team', project: 'garden' })).toBe('/api/usage/financials?by=tag&tag=team&project=garden');
    const billed = (key: string, costUsd: number, billedUsd: number) => { const r = row(key, costUsd); return { ...r, cost: { ...r.cost, billedUsd } }; };
    expect(sortRows([billed('a', 3, 0), billed('b', 1, 1)], 'billedUsd', 'desc').map((r) => r.key)).toEqual(['b', 'a']);
  });

  it('stacks the chart by the group when the token ledger can split by it, else by model', async () => {
    const { chartSplit } = (await import(MODEL)) as Model;
    expect(['repo', 'model', 'account', 'machine', 'tier', 'kind', 'day', 'job'].map(chartSplit)).toEqual(['repo', 'model', 'account', 'machine', 'model', 'model', 'model', 'model']);
  });
});

describe('the budget view (part 3)', () => {
  it('words each budget against its spend, and a month cap\'s forecast with its inputs', async () => {
    const { budgetText, budgetTitle } = (await import(MODEL)) as Model;
    expect(VIEW.budgets.map((b) => budgetText(b))).toEqual([
      'o/a, this month (2026-12): $3.00 of $2.00 (150%), reached',
      'first job, this run: 400k of 1.0M tokens (40%)',
    ]);
    expect(budgetTitle(VIEW.budgets[0]!)).toBe('Run rate: $3.00 used in 2.0 of 31 days, so $46.50 by the end of the month.');
    expect(budgetTitle(VIEW.budgets[1]!)).toBeUndefined();
  });

  it('words an account day budget (part 8) by its account, and says on hover what reaching it does', async () => {
    const { budgetText, budgetTitle } = (await import(MODEL)) as Model;
    const u: BudgetUse = { cap: 'accountDayCostUsd', window: 'day', key: 'claude-team', source: 'claude-team', account: 'team@example.com', period: '2026-12-03', unit: 'USD', limit: 50, used: 60, share: 1.2, reached: true };
    expect(budgetText(u)).toBe('Account team@example.com (claude-team), today (2026-12-03): $60.00 of $50.00 (120%), reached');
    const { account: _, ...noAccount } = u;
    expect(budgetText(noAccount)).toBe('Account of claude-team, today (2026-12-03): $60.00 of $50.00 (120%), reached');
    expect(budgetTitle(u)).toBe('The account day budget of the usage source claude-team: at it or over it, the jobs of its account run on the soft lanes only.');
  });

  it('words a month cap per project (part 10) by its project', async () => {
    const { budgetText } = (await import(MODEL)) as Model;
    const u: BudgetUse = { cap: 'projectMonthTokens', window: 'month', key: 'shed', project: 'shed', period: '2026-12', unit: 'tokens', limit: 1000, used: 400, share: 0.4, reached: false };
    expect(budgetText(u)).toBe('Project shed, this month (2026-12): 400 of 1.0k tokens (40%)');
  });

  it('the view lists each budget, the reached ones marked, a job\'s linked to its job view', async () => {
    await render(VIEW_MODULE, 'Financials');
    expect(texts('financials-budget')).toEqual(['o/a, this month (2026-12): $3.00 of $2.00 (150%), reached', 'first job, this run: 400k of 1.0M tokens (40%)']);
    expect(document.querySelector('[data-slot="financials-budget"]')!.getAttribute('data-reached')).toBe('true');
    expect(document.querySelector('[data-slot="financials-budget"]')!.getAttribute('title')).toBe('Run rate: $3.00 used in 2.0 of 31 days, so $46.50 by the end of the month.');
    expect(document.querySelectorAll<HTMLAnchorElement>('[data-slot="financials-budget"] a')[0]!.getAttribute('href')).toBe('#job/j1');
  });
});

describe('the Financials view', () => {
  it('reads this month by repository and shows the total, its change and forecast, the rows and the other tables', async () => {
    await render(VIEW_MODULE, 'Financials');
    // The first read leaves the range to the default of the financials settings (part 4); the daemon answers it.
    expect(financialsCalls()).toEqual(['/api/usage/financials?by=repo']);
    expect(calls).toContain('/api/usage/tokens?by=day&split=repo&since=2026-12-01');
    expect(texts('financials-total')[0]).toContain('$4.00');
    expect(texts('financials-change')).toEqual(['+100% against $2.00 in the period before']);
    expect(document.querySelector('[data-slot="financials-forecast"]')!.getAttribute('title')).toBe('Run rate: $4.00 spent in 2.0 of 31 days, so $62.00 by the end of the range.');
    expect(texts('financials-row-key')).toEqual(['o/a', 'o/b']);
    expect(texts('financials-tier').map((t) => t.split('$')[0])).toEqual(['strong', 'cheap']);
    expect(document.querySelector('[data-slot="financials-unit-all"]')!.getAttribute('title')).toBe(
      '3 merged pull requests: mean $1.00, median $0.80, worst decile $2.50 (the 90th percentile), 1.2M tokens on average.');
    expect(texts('financials-oversized')[0]).toContain('small fix');
    expect(texts('financials-oversized')[0]).toContain('$1.50');
    expect(document.querySelector<HTMLAnchorElement>('[data-slot="financials-oversized"] a')!.getAttribute('href')).toBe('#job/j9');
    expect(texts('financials-cache-shift')).toEqual(['o/b: The cache answered 10% of the input, against 60% in the period before.']);
    expect(texts('financials-chart-stack')).toEqual(['o/a', 'o/b']);
  });

  it('shows the routing savings: the frontier cost against the actual one, the shadow runs and the turns (issue #3020 part 7)', async () => {
    await render(VIEW_MODULE, 'Financials');
    expect(texts('financials-routing-total')[0]).toContain('$1.00 spent · $4.00 on the frontier model · saves $3.00 (75%)');
    expect(texts('financials-routing-total')[0]).toContain('1 job with no known frontier price, left out');
    expect(texts('financials-routing-job')[0]).toContain('routed fix');
    expect(texts('financials-routing-job')[0]).toContain('on claude-opus-5-5: $4.00, saves $3.00');
    expect(document.querySelector<HTMLAnchorElement>('[data-slot="financials-routing-job"] a')!.getAttribute('href')).toBe('#job/j7');
    expect(texts('financials-routing-shadow')[0]).toContain('escalation: 4 sampled · 3 same model · 1 another model');
    expect(texts('financials-routing-shadow')[0]).toContain('$0.50 ran, $2.00 on its choice');
    expect(texts('financials-routing-turns')[0]).toContain('5 on the efficient model, 1 on the frontier model');
    expect(texts('financials-routing-shadow-turns')[0]).toContain('3 on the efficient model, 2 on the frontier model');
  });

  it('shows each seat against its fee, idle and heavy marked, the pace value\'s inputs on hover, and the billed accounts (part 6)', async () => {
    await render(VIEW_MODULE, 'Financials');
    const seats = [...document.querySelectorAll<HTMLElement>('[data-slot="financials-seat"]')];
    expect(seats.map((s) => s.dataset.use)).toEqual(['idle', 'heavy']);
    expect(seats[0]!.textContent).toBe("2026-12 · quiet@example.com: $0.00 equivalent against a $100.00 seat fee: 0% of it, 0% at the month's pace · idle");
    expect(seats[1]!.textContent).toContain('$40.00 equivalent against a $200.00 seat fee: 20% of it, 310% at the month\'s pace · heavy');
    expect(seats[1]!.title).toBe('3 jobs, 9,000 tokens. Pace value: $40.00 equivalent over $200.00 × 2/31 days = $12.90, so 310%. Idle under 50%, heavy from 200%.');
    expect(texts('financials-billed-account')).toEqual(['2026-12 · api@example.com: $6.00 billed (api-key) · $6.00 equivalent · 1 job']);
  });

  it('shows the reasoning share per model against the period before, a sharp rise flagged with its inputs on hover (part 7)', async () => {
    await render(VIEW_MODULE, 'Financials');
    const rows = [...document.querySelectorAll<HTMLElement>('[data-slot="financials-reasoning"]')];
    expect(rows.map((r) => r.dataset.shift)).toEqual(['true', 'false']);
    expect(rows[0]!.textContent).toBe('gpt-5: 50% of the output was reasoning, against 10% in the period before · rose sharply');
    expect(rows[0]!.title).toBe('4 calls: 100,000 reasoning of 200,000 output tokens. The period before: 3 calls, 20,000 of 200,000. A shift: at least 2 times the share before, at least 10%, over at least 100,000 output tokens in each period.');
    expect(rows[1]!.textContent).toBe('claude-opus-5-5: 0% of the output was reasoning, no output in the period before');
    expect(texts('financials-reasoning-shift')).toEqual(['gpt-5: Reasoning was 50% of the output, against 10% in the period before. Look for a model, harness or hopper update between the two periods.']);
  });

  it('shows each work unit an admin named, its cost per unit, with its inputs on hover (part 11)', async () => {
    await render(VIEW_MODULE, 'Financials');
    const units = [...document.querySelectorAll<HTMLElement>('[data-slot="financials-work-unit"]')];
    expect(units.map((u) => u.textContent)).toEqual(['Reports: median $1.50 per unit · worst decile $2.00 · 2 done, $3.00 in all', 'Issues closed: none done in this range']);
    expect(units[0]!.title).toMatch(/^A job finished, by jobs of the kinds research\. 2 done: mean \$1\.50/);
  });

  it('a group, a range or custom dates read again', async () => {
    await render(VIEW_MODULE, 'Financials');
    await click(button(/^Model$/));
    expect(financialsCalls().at(-1)).toBe('/api/usage/financials?by=model');
    await click(button(/^Last 7 days$/));
    expect(financialsCalls().at(-1)).toBe('/api/usage/financials?range=week&by=model');
    await click(button(/^Custom$/));
    await type(document.querySelector<HTMLInputElement>('[data-slot="financials-from"]')!, '2026-11-01');
    await type(document.querySelector<HTMLInputElement>('[data-slot="financials-to"]')!, '2026-11-30');
    expect(financialsCalls().at(-1)).toBe('/api/usage/financials?range=custom&from=2026-11-01&to=2026-11-30&by=model');
  });

  it('a tag group reads the tag key picked (part 5)', async () => {
    await render(VIEW_MODULE, 'Financials');
    await click(button(/^Tag$/));
    expect(financialsCalls().at(-1)).toBe('/api/usage/financials?by=tag&tag=team');
    await click(button(/^Cost center$/));
    expect(financialsCalls().at(-1)).toBe('/api/usage/financials?by=tag&tag=cost_center');
    await click(button(/^Project$/));
    expect(financialsCalls().at(-1)).toBe('/api/usage/financials?by=project');
    expect(texts('financials-billed')).toEqual(['$0.00']);
  });

  it('a column header sorts the rows, and the filter keeps the rows whose key holds its text', async () => {
    await render(VIEW_MODULE, 'Financials');
    await click(button(/^Jobs/));
    expect(texts('financials-row-key')).toEqual(['o/b', 'o/a']);
    await click(button(/^Jobs/));
    expect(texts('financials-row-key')).toEqual(['o/a', 'o/b']);
    await type(document.querySelector<HTMLInputElement>('[data-slot="financials-filter"]')!, 'o/b');
    expect(texts('financials-row-key')).toEqual(['o/b']);
  });

  it('a row drills down to its jobs, each linked to its job view', async () => {
    await render(VIEW_MODULE, 'Financials');
    await click(document.querySelector<HTMLButtonElement>('[data-slot="financials-row-key"]')!);
    expect(financialsCalls().at(-1)).toBe('/api/usage/financials?by=repo&key=o%2Fa');
    const links = [...document.querySelectorAll<HTMLAnchorElement>('[data-slot="financials-drill-job"] a')];
    expect(links.map((a) => [a.textContent, a.getAttribute('href')])).toEqual([['first job', '#job/j1'], ['j2', '#job/j2']]);
  });

  it('Export CSV and Export JSON read the same query as a file', async () => {
    await render(VIEW_MODULE, 'Financials');
    await click(button(/^Export CSV$/));
    await click(button(/^Export JSON$/));
    expect(financialsCalls().slice(-2)).toEqual(['/api/usage/financials?by=repo&format=csv', '/api/usage/financials?by=repo&format=json']);
    expect(saved).toEqual(['financials-repo-2026-12-01.csv', 'financials-repo.json']);
  });
});

describe('the Dashboard\'s Financials panel', () => {
  it('shows this month so far, its change, the forecast and the top spenders, and links to the view', async () => {
    await render(PANEL, 'FinancialsPanel');
    expect(financialsCalls()).toEqual(['/api/usage/financials?range=month&by=repo']);
    expect(texts('financials-panel-total')[0]).toContain('$4.00');
    expect(texts('financials-panel-total')[0]).toContain('+100%');
    expect(document.querySelector('[data-slot="financials-panel-forecast"]')!.getAttribute('title')).toBe('Run rate: $4.00 spent in 2.0 of 31 days, so $62.00 by the end of the range.');
    expect(texts('financials-panel-row').map((t) => t.split('$')[0])).toEqual(['o/a', 'o/b']);
    expect(document.querySelector<HTMLAnchorElement>('[data-slot="financials-panel-open"]')!.getAttribute('href')).toBe('#usage/financials');
  });

  it('counts this month\'s idle and heavy subscription seats, the thresholds on hover (part 14)', async () => {
    await render(PANEL, 'FinancialsPanel');
    const seats = document.querySelector<HTMLElement>('[data-slot="financials-panel-seats"]')!;
    expect(seats.textContent).toBe('Subscription seats in 2026-12: 2 · 1 idle · 1 heavy');
    expect(seats.title).toBe('A seat is idle under 50% of its seat fee at the month\'s pace, heavy from 200%. Open Financials to see each seat.');
  });

  it('words the seat count, or nothing with no seat in the newest month (part 14)', async () => {
    const { seatCountText } = (await import('../../ui/src/model/financials-value.ts')) as { seatCountText(v: FinancialsView['value']): string | undefined };
    expect(seatCountText(VIEW.value)).toBe('Subscription seats in 2026-12: 2 · 1 idle · 1 heavy');
    expect(seatCountText({ ...VIEW.value, idle: 0, heavy: 0, seats: [{ ...VIEW.value.seats[1]!, use: 'normal' }] })).toBe('Subscription seats in 2026-12: 1 · none idle');
    expect(seatCountText({ ...VIEW.value, months: ['2026-11', '2026-12'], seats: [{ ...VIEW.value.seats[0]!, month: '2026-11' }], idle: 0, heavy: 0 })).toBeUndefined();
    expect(seatCountText({ ...VIEW.value, seats: [] })).toBeUndefined();
  });
});
